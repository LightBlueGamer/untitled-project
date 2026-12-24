import type { PoolClient } from "pg";
import { getCache, getPool } from "../../core/database.js";
import { recordOpsEvent } from "../../core/opsEvents.js";
import { isDeletedPlayer } from "./deletedPlayers.js";
import { createNotification } from "./notifications.js";

export const deletionReasons = ["not_playing", "privacy", "starting_over", "other"] as const;
export type DeletionReason = typeof deletionReasons[number];
export const deletionDelayDays = 7;

type Queryable = Pick<PoolClient, "query">;

export class AccountDeletionError extends Error {
    constructor(message: string, public readonly status = 400) { super(message); }
}

export interface DeletionBlockers {
    clear: boolean;
    trades: number;
    auctions: { selling: number; leading: number };
    bets: { duels: number; tables: number; houseLearns: number; blackjack: number };
}

export interface DeletionRequest {
    status: "pending" | "approved" | "declined";
    createdAt: Date;
    deleteAfter: Date | null;
    message: string | null;
}

export async function deletionBlockers(playerId: string, client: Queryable = getPool()): Promise<DeletionBlockers> {
    const [rows, blackjack] = await Promise.all([
        client.query<{ trades: number; selling: number; leading: number; duels: number; tables: number; house_learns: number }>(
            `SELECT
                (SELECT count(*)::int FROM trades WHERE status IN ('invited','active') AND (inviter=$1 OR invitee=$1)) AS trades,
                (SELECT count(*)::int FROM auctions WHERE status='active' AND seller_id=$1) AS selling,
                (SELECT count(*)::int FROM auctions WHERE status='active' AND high_bidder=$1) AS leading,
                (SELECT count(*)::int FROM companion_duels WHERE status='active' AND (player_one=$1 OR player_two=$1))
                    + (SELECT count(*)::int FROM companion_duel_challenges
                        WHERE expires_at>clock_timestamp() AND (challenger=$1 OR challenged=$1)) AS duels,
                (SELECT count(*)::int FROM casino_lobbies l WHERE l.data->>'status'<>'finished' AND EXISTS (
                    SELECT 1 FROM jsonb_array_elements(l.data->'members') m
                    WHERE m->>'id'=$1 AND COALESCE(m->>'left','false')<>'true'))
                    + (SELECT count(*)::int FROM casino_lobby_escrow WHERE user_id=$1) AS tables,
                (SELECT count(*)::int FROM house_learns_matches WHERE status='active' AND player_id=$1) AS house_learns`,
            [playerId],
        ),
        getCache().exists(`blackjack:${playerId}`),
    ]);
    const row = rows.rows[0];
    const bets = { duels: row.duels, tables: row.tables, houseLearns: row.house_learns, blackjack };
    const auctions = { selling: row.selling, leading: row.leading };
    const total = row.trades + auctions.selling + auctions.leading + Object.values(bets).reduce((sum, count) => sum + count, 0);
    return { clear: total === 0, trades: row.trades, auctions, bets };
}

export function describeBlockers({ trades, auctions, bets }: DeletionBlockers): string {
    const betCount = Object.values(bets).reduce((sum, count) => sum + count, 0);
    return [
        trades && "trades",
        auctions.selling + auctions.leading && "auctions",
        betCount && "bets",
    ].filter(Boolean).join(", ");
}

async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const result = await work(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}

async function lockPlayer(client: PoolClient, playerId: string): Promise<void> {
    const player = await client.query("SELECT id FROM players WHERE id=$1 FOR UPDATE", [playerId]);
    if (!player.rowCount || isDeletedPlayer(playerId)) throw new AccountDeletionError("There is no player profile to delete.", 404);
}

export async function getDeletionRequest(playerId: string): Promise<DeletionRequest | null> {
    const result = await getPool().query<{
        status: string; created_at: Date; delete_after: Date | null; message: string | null;
    }>(
        `SELECT status, created_at, delete_after, message FROM account_deletion_requests
         WHERE player_id=$1 ORDER BY id DESC LIMIT 1`, [playerId],
    );
    const row = result.rows[0];
    if (!row || (row.status !== "pending" && row.status !== "approved" && row.status !== "declined")) return null;
    return { status: row.status, createdAt: row.created_at, deleteAfter: row.delete_after, message: row.message };
}

export async function requestDeletion(playerId: string, reason: DeletionReason | null, note: string | null): Promise<void> {
    await transaction(async client => {
        await lockPlayer(client, playerId);
        const blockers = await deletionBlockers(playerId, client);
        if (!blockers.clear) throw new AccountDeletionError(`Finish these first: ${describeBlockers(blockers)}.`, 409);
        const created = await client.query(
            `INSERT INTO account_deletion_requests (player_id, reason, note) VALUES ($1,$2,$3)
             ON CONFLICT (player_id) WHERE status IN ('pending','approved') DO NOTHING RETURNING id`,
            [playerId, reason, note],
        );
        if (!created.rowCount) throw new AccountDeletionError("You already have an open deletion request.", 409);
    });
    await recordOpsEvent({
        source: "api", kind: "deletion_request", title: "New account deletion request",
        body: "Review it under Deletion requests on the developer page.",
    });
}

export async function cancelDeletion(playerId: string): Promise<void> {
    await transaction(async client => {
        await lockPlayer(client, playerId);
        const cancelled = await client.query(
            `UPDATE account_deletion_requests SET status='cancelled', reason=NULL, note=NULL, delete_after=NULL, blocked_at=NULL
             WHERE player_id=$1 AND status IN ('pending','approved') RETURNING id`, [playerId],
        );
        if (!cancelled.rowCount) throw new AccountDeletionError("You have no open deletion request.", 404);
    });
}

export async function reviewDeletion(
    requestId: string, reviewer: string, action: "approve" | "decline", message: string | null = null,
): Promise<void> {
    await transaction(async client => {
        const found = await client.query<{ player_id: string | null }>(
            "SELECT player_id FROM account_deletion_requests WHERE id=$1", [requestId],
        );
        const playerId = found.rows[0]?.player_id;
        if (!playerId) throw new AccountDeletionError("Deletion request not found.", 404);
        await lockPlayer(client, playerId);
        const request = await client.query<{ status: string }>(
            "SELECT status FROM account_deletion_requests WHERE id=$1 FOR UPDATE", [requestId],
        );
        const status = request.rows[0]?.status;
        if (status !== "pending" && !(status === "approved" && action === "decline")) {
            throw new AccountDeletionError("This request has already been handled.", 409);
        }
        if (action === "approve") {
            const blockers = await deletionBlockers(playerId, client);
            if (!blockers.clear) throw new AccountDeletionError(`This player still has open ${describeBlockers(blockers)}.`, 409);
            await client.query("DELETE FROM companion_duel_queue WHERE player_id=$1", [playerId]);
            await client.query(
                `UPDATE account_deletion_requests SET status='approved', reviewed_by=$2, reviewed_at=clock_timestamp(),
                    delete_after=clock_timestamp()+$3*interval '1 day' WHERE id=$1`,
                [requestId, reviewer, deletionDelayDays],
            );
            await createNotification(playerId, "Account deletion approved",
                `Your account will be deleted in ${deletionDelayDays} days. You can still keep it until then.`, "/delete-account", client);
        } else {
            await client.query(
                `UPDATE account_deletion_requests SET status='declined', reviewed_by=$2, reviewed_at=clock_timestamp(),
                    message=$3, reason=NULL, note=NULL, delete_after=NULL, blocked_at=NULL WHERE id=$1`,
                [requestId, reviewer, message],
            );
            await createNotification(playerId, status === "approved" ? "Account deletion stopped" : "Account deletion declined",
                message ? `Message from the developer: ${message}` : "Your account will not be deleted.", "/delete-account", client);
        }
    });
}

export async function listDeletionRequests() {
    const result = await getPool().query<{
        id: string; player_id: string; name: string; status: "pending" | "approved"; reason: string | null; note: string | null;
        created_at: Date; delete_after: Date | null; blocked_at: Date | null; first_seen: string | null;
        prestige: number; level: number; balance: string;
    }>(
        `SELECT r.id::text, r.player_id, COALESCE(NULLIF(p.data->>'name',''), p.id) AS name, r.status, r.reason, r.note,
            r.created_at, r.delete_after, r.blocked_at,
            to_char(LEAST((SELECT min(created_at) FROM companion_events e WHERE e.player_id=p.id),
                (SELECT min(created_at) FROM casino_bets b WHERE b.user_id=p.id),
                (SELECT min(day) FROM player_daily_worth w WHERE w.player_id=p.id)),'YYYY-MM-DD') AS first_seen,
            COALESCE((p.data->>'prestige')::int,0) AS prestige, COALESCE((p.data->>'level')::int,1) AS level,
            COALESCE(p.data->>'balance','0') AS balance
         FROM account_deletion_requests r JOIN players p ON p.id=r.player_id
         WHERE r.status IN ('pending','approved') ORDER BY r.status DESC, COALESCE(r.delete_after,r.created_at), r.id`,
    );
    return Promise.all(result.rows.map(async row => ({
        id: row.id, playerId: row.player_id, name: row.name, status: row.status, reason: row.reason, note: row.note,
        createdAt: row.created_at, deleteAfter: row.delete_after, blocked: row.blocked_at !== null,
        firstSeen: row.first_seen, prestige: row.prestige, level: row.level, balance: Number(row.balance),
        blockers: await deletionBlockers(row.player_id),
    })));
}

async function isDeletionScheduled(playerIds: readonly string[], client: Queryable): Promise<string[]> {
    const result = await client.query<{ player_id: string }>(
        "SELECT player_id FROM account_deletion_requests WHERE player_id=ANY($1::text[]) AND status='approved'", [playerIds],
    );
    return result.rows.map(row => row.player_id);
}

export async function dealProblem(client: Queryable, user: string, other?: string): Promise<string | null> {
    if (other !== undefined && isDeletedPlayer(other)) return "This player is not accepting trades or battles.";
    const scheduled = await isDeletionScheduled(other === undefined ? [user] : [user, other], client);
    if (scheduled.includes(user)) {
        return "Your account is scheduled for deletion, so you can't start new trades, auctions, bids or bets. Keep your account to start new ones.";
    }
    return scheduled.length ? "This player is not accepting trades or battles." : null;
}
