import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import Player from "../../classes/Player.js";
import { getPool } from "../../core/database.js";
import { getIndividualCompanionTeam } from "./teamStorage.js";
import {
    BATTLE_RULES, BattleError, companionDuelView, newCompanionDuel, playCompanionDuelRound, validateCompanionAction,
    type BattleAction, type CompanionBattle,
} from "./companionBattle.js";
import { BattleRequestError } from "./companionBattleStorage.js";
import { ADVISORY_LOCKS } from "../../core/advisoryLocks.js";
import { dealProblem } from "../players/accountDeletion.js";
import { notDeletedPlayer } from "../players/deletedPlayers.js";

const MAX_BALANCE = 9007199254740991n;
export const MAX_DUEL_WAGER = Number(MAX_BALANCE / 2n);
const LOCK = ADVISORY_LOCKS.companionDuels;

interface DuelRow {
    id: string;
    player_one: string;
    player_two: string;
    one_name: string;
    two_name: string;
    wager: string;
    revision: number;
    state: CompanionBattle;
    action_one: BattleAction | null;
    action_two: BattleAction | null;
    status: "active" | "finished";
    deadline: Date;
    server_now: Date;
    expired: boolean;
    reason: string | null;
    due_one: string;
    due_two: string;
}

interface ChallengeRow {
    id: string;
    challenger: string;
    challenged: string;
    challenger_name: string;
    challenged_name: string;
    wager: string;
    expires_at: Date;
}

interface Transaction {
    client: PoolClient;
    changed: Set<string>;
}

export async function initializeCompanionDuels(): Promise<void> {
    await getPool().query(`
        CREATE TABLE IF NOT EXISTS companion_duels (
            id UUID PRIMARY KEY, player_one TEXT NOT NULL REFERENCES players(id),
            player_two TEXT NOT NULL REFERENCES players(id), wager BIGINT NOT NULL CHECK (wager >= 0),
            revision INTEGER NOT NULL DEFAULT 0, state JSONB NOT NULL,
            action_one JSONB, action_two JSONB, status TEXT NOT NULL,
            deadline TIMESTAMPTZ NOT NULL, reason TEXT,
            due_one NUMERIC NOT NULL DEFAULT 0, due_two NUMERIC NOT NULL DEFAULT 0,
            created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
            finished_at TIMESTAMPTZ, CHECK (player_one <> player_two)
        );
        CREATE INDEX IF NOT EXISTS companion_duels_one_idx ON companion_duels (player_one, status);
        CREATE INDEX IF NOT EXISTS companion_duels_two_idx ON companion_duels (player_two, status);
        CREATE INDEX IF NOT EXISTS companion_duels_deadline_idx ON companion_duels (deadline) WHERE status = 'active';
        CREATE TABLE IF NOT EXISTS companion_duel_challenges (
            id UUID PRIMARY KEY, challenger TEXT NOT NULL REFERENCES players(id),
            challenged TEXT NOT NULL REFERENCES players(id), wager BIGINT NOT NULL CHECK (wager >= 0),
            expires_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp() + interval '10 minutes',
            last_seen TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(), CHECK (challenger <> challenged)
        );
        ALTER TABLE companion_duel_challenges ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'web';
        CREATE INDEX IF NOT EXISTS companion_duel_challenges_target_idx ON companion_duel_challenges (challenged);
        CREATE TABLE IF NOT EXISTS companion_duel_discord_messages (
            channel_id TEXT NOT NULL, message_id TEXT NOT NULL, owner_id TEXT NOT NULL REFERENCES players(id),
            challenge_id UUID, duel_id UUID,
            PRIMARY KEY (channel_id, message_id)
        );
        CREATE TABLE IF NOT EXISTS companion_duel_queue (
            player_id TEXT PRIMARY KEY REFERENCES players(id),
            queued_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
            last_seen TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
        )
    `);
}

async function transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
    const client = await getPool().connect();
    const changed = new Set<string>();
    let result: T;
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK]);
        result = await work({ client, changed });
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
    const invalidations = await Promise.allSettled([...changed].map(id => Player.invalidate(id)));
    if (invalidations.some(result => result.status === "rejected")) {
        invalidations.forEach(result => {
            if (result.status === "rejected") console.error("Duel saved but player cache could not be refreshed:", result.reason);
        });
        throw new BattleRequestError("The battle was saved, but the balance cache could not be refreshed. Refresh to check it.", 500);
    }
    return result;
}

const duelSelect = `
    SELECT d.*, d.wager::text, d.due_one::text, d.due_two::text,
           d.deadline <= clock_timestamp() AS expired, clock_timestamp() AS server_now,
           COALESCE(NULLIF(btrim(p1.data->>'name'), ''), 'Player') AS one_name,
           COALESCE(NULLIF(btrim(p2.data->>'name'), ''), 'Player') AS two_name
    FROM companion_duels d JOIN players p1 ON p1.id=d.player_one JOIN players p2 ON p2.id=d.player_two
`;
const challengeSelect = `
    SELECT c.*, c.wager::text,
           COALESCE(NULLIF(btrim(p1.data->>'name'), ''), 'Player') AS challenger_name,
           COALESCE(NULLIF(btrim(p2.data->>'name'), ''), 'Player') AS challenged_name
    FROM companion_duel_challenges c
    JOIN players p1 ON p1.id=c.challenger JOIN players p2 ON p2.id=c.challenged
`;

async function lockPlayers(client: PoolClient, ids: string[]): Promise<void> {
    const result = await client.query("SELECT id FROM players WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE", [ids]);
    if (result.rowCount !== ids.length) throw new BattleRequestError("Player not found.", 404);
}

async function assertCanDuel(client: PoolClient, user: string, other?: string): Promise<void> {
    const problem = await dealProblem(client, user, other);
    if (problem) throw new BattleRequestError(problem, 409);
}

async function assertAvailable(client: PoolClient, id: string): Promise<void> {
    const active = await client.query(`
        SELECT 1 FROM companion_duels WHERE status='active' AND (player_one=$1 OR player_two=$1)
        UNION ALL SELECT 1 FROM companion_battles WHERE player_id=$1 AND state->>'result' IS NULL
        LIMIT 1
    `, [id]);
    if (active.rowCount) throw new BattleRequestError("Finish or forfeit the current battle first.", 409);
}

async function debit(tx: Transaction, id: string, wager: number): Promise<void> {
    if (!wager) return;
    const result = await tx.client.query(`
        UPDATE players SET data=jsonb_set(data,'{balance}',to_jsonb(COALESCE((data->>'balance')::numeric,0)-$2::numeric))
        WHERE id=$1 AND COALESCE((data->>'balance')::numeric,0)>=$2::numeric RETURNING id
    `, [id, wager]);
    if (!result.rowCount) throw new BattleRequestError("A player no longer has enough balance for this bet.", 409);
    tx.changed.add(id);
}

async function claim(tx: Transaction, user: string): Promise<void> {
    const rows = await tx.client.query<DuelRow>(`${duelSelect}
        WHERE d.status='finished' AND ((d.player_one=$1 AND d.due_one>0) OR (d.player_two=$1 AND d.due_two>0))
        ORDER BY d.finished_at, d.id FOR UPDATE OF d`, [user]);
    for (const row of rows.rows) {
        const one = row.player_one === user;
        const due = BigInt(one ? row.due_one : row.due_two);
        const balance = await tx.client.query<{ balance: string }>(
            "SELECT COALESCE((data->>'balance')::numeric,0)::text AS balance FROM players WHERE id=$1 FOR UPDATE", [user],
        );
        if (!balance.rowCount) throw new BattleRequestError("Player not found.", 404);
        const room = MAX_BALANCE - BigInt(balance.rows[0].balance);
        const amount = room > 0n ? (due < room ? due : room) : 0n;
        if (!amount) break;
        await tx.client.query(
            "UPDATE players SET data=jsonb_set(data,'{balance}',to_jsonb(COALESCE((data->>'balance')::numeric,0)+$2::numeric)) WHERE id=$1",
            [user, amount.toString()],
        );
        await tx.client.query(
            one ? "UPDATE companion_duels SET due_one=due_one-$2::numeric WHERE id=$1"
                : "UPDATE companion_duels SET due_two=due_two-$2::numeric WHERE id=$1",
            [row.id, amount.toString()],
        );
        tx.changed.add(user);
    }
}

async function settle(tx: Transaction, row: DuelRow, result: "win" | "loss" | "draw", reason: string): Promise<void> {
    row.state.result = result;
    row.state.botAction = null;
    row.status = "finished";
    row.reason = reason;
    row.action_one = row.action_two = null;
    const wager = BigInt(row.wager);
    const dueOne = result === "win" ? wager * 2n : result === "draw" ? wager : 0n;
    const dueTwo = result === "loss" ? wager * 2n : result === "draw" ? wager : 0n;
    await tx.client.query(`
        UPDATE companion_duels SET status='finished', state=$2::jsonb, action_one=NULL, action_two=NULL,
            reason=$3, due_one=$4::numeric, due_two=$5::numeric, revision=$6, finished_at=clock_timestamp()
        WHERE id=$1 AND status='active'
    `, [row.id, JSON.stringify(row.state), reason, dueOne.toString(), dueTwo.toString(), row.revision]);
    await claim(tx, row.player_one);
    await claim(tx, row.player_two);
}

async function expire(tx: Transaction, row: DuelRow): Promise<boolean> {
    if (row.status !== "active" || !row.expired) return false;
    const result = row.action_one ? "win" : row.action_two ? "loss" : "draw";
    row.state.events = [];
    row.state.log = [result === "draw" ? "Neither player chose a move in time." : "A player ran out of time."];
    await settle(tx, row, result, row.state.log[0]);
    return true;
}

async function readDuel(client: PoolClient, id: string, user: string): Promise<DuelRow> {
    const result = await client.query<DuelRow>(`${duelSelect}
        WHERE d.id=$1 AND (d.player_one=$2 OR d.player_two=$2) FOR UPDATE OF d`, [id, user]);
    if (!result.rows[0]) throw new BattleRequestError("Battle not found.", 404);
    return result.rows[0];
}

function duelView(row: DuelRow, user: string) {
    const one = row.player_one === user;
    return {
        id: row.id, revision: row.revision, rules: BATTLE_RULES, mode: "pvp" as const,
        battle: companionDuelView(row.state, one ? "player" : "bot", {
            id: one ? row.player_two : row.player_one, name: one ? row.two_name : row.one_name,
        }),
        submitted: Boolean(one ? row.action_one : row.action_two),
        opponentSubmitted: Boolean(one ? row.action_two : row.action_one),
        deadline: row.deadline, serverNow: row.server_now, wager: Number(row.wager), reason: row.reason,
    };
}

async function createDuel(tx: Transaction, first: string, second: string, wager: number, challengeId?: string): Promise<DuelRow> {
    await lockPlayers(tx.client, [first, second]);
    await assertCanDuel(tx.client, second, first);
    await assertAvailable(tx.client, first);
    await assertAvailable(tx.client, second);
    const state = newCompanionDuel(await getIndividualCompanionTeam(first, tx.client), await getIndividualCompanionTeam(second, tx.client));
    await debit(tx, first, wager);
    await debit(tx, second, wager);
    const id = randomUUID();
    await tx.client.query(`
        INSERT INTO companion_duels (id, player_one, player_two, wager, state, status, deadline)
        VALUES ($1,$2,$3,$4,$5::jsonb,'active',clock_timestamp()+interval '60 seconds')
    `, [id, first, second, wager, JSON.stringify(state)]);
    if (challengeId) await tx.client.query(
        "UPDATE companion_duel_discord_messages SET duel_id=$2, challenge_id=NULL WHERE challenge_id=$1", [challengeId, id],
    );
    await tx.client.query("DELETE FROM companion_duel_queue WHERE player_id=ANY($1::text[])", [[first, second]]);
    await tx.client.query("DELETE FROM companion_duel_challenges WHERE challenger=ANY($1::text[]) OR challenged=ANY($1::text[])", [[first, second]]);
    return readDuel(tx.client, id, first);
}

function validateWager(wager: unknown): asserts wager is number {
    if (typeof wager !== "number" || !Number.isSafeInteger(wager) || wager < 0 || wager > MAX_DUEL_WAGER) {
        throw new BattleRequestError(`Bet must be a whole number between 0 and ${MAX_DUEL_WAGER}.`, 400);
    }
}

export async function searchDuelPlayers(user: string, search: string) {
    const text = search.trim();
    if (!text || text.length > 100) throw new BattleRequestError("Enter a player name or ID of up to 100 characters.", 400);
    const result = await getPool().query<{ id: string; name: string }>(`
        SELECT id, COALESCE(NULLIF(btrim(data->>'name'), ''), 'Player') AS name FROM players
        WHERE id<>$1 AND ${notDeletedPlayer()} AND (strpos(lower(COALESCE(data->>'name','')),lower($2))>0 OR strpos(lower(id),lower($2))>0)
        ORDER BY lower(COALESCE(data->>'name','')),id LIMIT 20
    `, [user, text]);
    return result.rows;
}

export async function createDuelChallenge(user: string, opponent: string, wager: unknown,
    discordMessage?: { channelId: string; messageId: string }) {
    validateWager(wager);
    if (!opponent || opponent === user || opponent.length > 100) throw new BattleRequestError("Choose another player.", 400);
    return transaction(async tx => {
        await lockPlayers(tx.client, [user, opponent]);
        await assertCanDuel(tx.client, user, opponent);
        await assertAvailable(tx.client, user);
        await assertAvailable(tx.client, opponent);
        newCompanionDuel(await getIndividualCompanionTeam(user, tx.client), await getIndividualCompanionTeam(opponent, tx.client));
        if (wager) {
            const balances = await tx.client.query<{ id: string }>(
                "SELECT id FROM players WHERE id=ANY($1::text[]) AND COALESCE((data->>'balance')::numeric,0)>=$2::numeric", [[user, opponent], wager],
            );
            if (balances.rowCount !== 2) throw new BattleRequestError("Both players need enough balance for the bet.", 409);
        }
        await tx.client.query("DELETE FROM companion_duel_challenges WHERE challenger=$1", [user]);
        const id = randomUUID();
        await tx.client.query("INSERT INTO companion_duel_challenges (id,challenger,challenged,wager,source) VALUES ($1,$2,$3,$4,$5)",
            [id, user, opponent, wager, discordMessage ? "discord" : "web"]);
        if (discordMessage) await tx.client.query(`
            INSERT INTO companion_duel_discord_messages (channel_id,message_id,owner_id,challenge_id)
            VALUES ($1,$2,$3,$4)
        `, [discordMessage.channelId, discordMessage.messageId, user, id]);
        return { id };
    });
}

export async function acceptDuelChallenge(user: string, id: string) {
    return transaction(async tx => {
        const result = await tx.client.query<ChallengeRow>(`${challengeSelect}
            WHERE c.id=$1 AND c.challenged=$2 AND c.expires_at>clock_timestamp()
              AND (c.source='discord' OR c.last_seen>clock_timestamp()-interval '15 seconds') FOR UPDATE OF c`, [id, user]);
        const challenge = result.rows[0];
        if (!challenge) throw new BattleRequestError("Challenge expired or the challenger is no longer online.", 409);
        return duelView(await createDuel(tx, challenge.challenger, user, Number(challenge.wager), id), user);
    });
}

export async function cancelDuelChallenge(user: string, id: string): Promise<void> {
    await transaction(async tx => {
        const result = await tx.client.query("DELETE FROM companion_duel_challenges WHERE id=$1 AND (challenger=$2 OR challenged=$2)", [id, user]);
        if (!result.rowCount) throw new BattleRequestError("Challenge not found.", 404);
    });
}

export async function joinDuelQueue(user: string) {
    return transaction(async tx => {
        await lockPlayers(tx.client, [user]);
        await assertCanDuel(tx.client, user);
        await assertAvailable(tx.client, user);
        const team = await getIndividualCompanionTeam(user, tx.client);
        if (!team.length) throw new BattleRequestError("Add companions to your team first.", 400);
        newCompanionDuel(team, team);
        const candidates = await tx.client.query<{ player_id: string }>(`
            SELECT player_id FROM companion_duel_queue WHERE player_id<>$1
              AND last_seen>clock_timestamp()-interval '15 seconds' ORDER BY queued_at,player_id
        `, [user]);
        for (const candidate of candidates.rows) {
            try {
                return { match: duelView(await createDuel(tx, candidate.player_id, user, 0), user), queued: false };
            } catch (error) {
                if (!(error instanceof BattleError) && (!(error instanceof BattleRequestError) || error.status !== 409)) throw error;
                await tx.client.query("DELETE FROM companion_duel_queue WHERE player_id=$1", [candidate.player_id]);
            }
        }
        await tx.client.query(`
            INSERT INTO companion_duel_queue (player_id) VALUES ($1)
            ON CONFLICT (player_id) DO UPDATE SET last_seen=clock_timestamp()
        `, [user]);
        return { match: null, queued: true };
    });
}

export async function leaveDuelQueue(user: string): Promise<void> {
    await transaction(async tx => { await tx.client.query("DELETE FROM companion_duel_queue WHERE player_id=$1", [user]); });
}

export async function getDuelStatus(user: string) {
    return transaction(async tx => {
        await claim(tx, user);
        await tx.client.query("DELETE FROM companion_duel_queue WHERE player_id=$1 AND last_seen<=clock_timestamp()-interval '15 seconds'", [user]);
        await tx.client.query("DELETE FROM companion_duel_challenges WHERE challenger=$1 AND source='web' AND last_seen<=clock_timestamp()-interval '15 seconds'", [user]);
        await tx.client.query("UPDATE companion_duel_queue SET last_seen=clock_timestamp() WHERE player_id=$1", [user]);
        await tx.client.query("UPDATE companion_duel_challenges SET last_seen=clock_timestamp() WHERE challenger=$1", [user]);
        const active = await tx.client.query<DuelRow>(`${duelSelect}
            WHERE d.status='active' AND (d.player_one=$1 OR d.player_two=$1) FOR UPDATE OF d`, [user]);
        const row = active.rows[0];
        if (row) await expire(tx, row);
        const challenges = await tx.client.query<ChallengeRow>(`${challengeSelect}
            WHERE (c.challenger=$1 OR c.challenged=$1) AND c.expires_at>clock_timestamp()
              AND (c.source='discord' OR c.last_seen>clock_timestamp()-interval '15 seconds') ORDER BY c.expires_at`, [user]);
        const queue = await tx.client.query("SELECT 1 FROM companion_duel_queue WHERE player_id=$1", [user]);
        const owed = await tx.client.query<{ total: string }>(`
            SELECT COALESCE(sum(CASE WHEN player_one=$1 THEN due_one ELSE due_two END),0)::text AS total
            FROM companion_duels WHERE status='finished' AND (player_one=$1 OR player_two=$1)
        `, [user]);
        return {
            match: row ? duelView(row, user) : null, queued: Boolean(queue.rowCount), owed: owed.rows[0].total,
            challenges: challenges.rows.map(challenge => ({
                id: challenge.id, incoming: challenge.challenged === user,
                opponent: challenge.challenger === user ? challenge.challenged_name : challenge.challenger_name,
                wager: Number(challenge.wager), expiresAt: challenge.expires_at,
            })),
        };
    });
}

export async function getDuel(user: string, id: string) {
    return transaction(async tx => {
        await claim(tx, user);
        const row = await readDuel(tx.client, id, user);
        await expire(tx, row);
        return duelView(row, user);
    });
}

export async function getDiscordDuelViews(user: string, id: string) {
    return transaction(async tx => {
        const row = await readDuel(tx.client, id, user);
        await expire(tx, row);
        const opponent = row.player_one === user ? row.player_two : row.player_one;
        return { first: duelView(row, user), second: duelView(row, opponent), opponent };
    });
}

export async function updateDuel(user: string, id: string, revision: number, action: BattleAction | "forfeit") {
    return transaction(async tx => {
        const row = await readDuel(tx.client, id, user);
        if (await expire(tx, row)) return duelView(row, user);
        if (row.status !== "active") return duelView(row, user);
        if (row.revision !== revision) throw new BattleRequestError("Battle changed. Refresh and try again.", 409);
        const one = row.player_one === user;
        if (action === "forfeit") {
            row.state.events = [];
            row.state.log = ["A player forfeited the battle."];
            await settle(tx, row, one ? "loss" : "win", row.state.log[0]);
        } else {
            if (one ? row.action_one : row.action_two) throw new BattleRequestError("You already chose a move this round.", 409);
            validateCompanionAction(row.state, one ? "player" : "bot", action);
            if (one) row.action_one = action;
            else row.action_two = action;
            if (row.action_one && row.action_two) {
                playCompanionDuelRound(row.state, row.action_one, row.action_two);
                row.action_one = row.action_two = null;
                row.revision++;
                if (row.state.result) {
                    await settle(tx, row, row.state.result === "win" ? "win" : row.state.result === "loss" ? "loss" : "draw", "Battle complete.");
                } else {
                    const updated = await tx.client.query<{ deadline: Date; server_now: Date }>(`
                        UPDATE companion_duels SET state=$2::jsonb, action_one=NULL, action_two=NULL, revision=$3,
                            deadline=clock_timestamp()+interval '60 seconds' WHERE id=$1 RETURNING deadline,clock_timestamp() AS server_now
                    `, [row.id, JSON.stringify(row.state), row.revision]);
                    row.deadline = updated.rows[0].deadline;
                    row.server_now = updated.rows[0].server_now;
                }
            } else {
                await tx.client.query("UPDATE companion_duels SET action_one=$2::jsonb, action_two=$3::jsonb WHERE id=$1", [
                    row.id, row.action_one ? JSON.stringify(row.action_one) : null, row.action_two ? JSON.stringify(row.action_two) : null,
                ]);
            }
        }
        return duelView(row, user);
    });
}

export async function tickCompanionDuels(): Promise<void> {
    await transaction(async tx => {
        await tx.client.query("DELETE FROM companion_duel_queue WHERE last_seen<=clock_timestamp()-interval '15 seconds'");
        await tx.client.query("DELETE FROM companion_duel_challenges WHERE expires_at<=clock_timestamp() OR (source='web' AND last_seen<=clock_timestamp()-interval '15 seconds')");
        const expired = await tx.client.query<DuelRow>(`${duelSelect}
            WHERE d.status='active' AND d.deadline<=clock_timestamp() ORDER BY d.deadline LIMIT 100 FOR UPDATE OF d`);
        for (const row of expired.rows) await expire(tx, row);
    });
}

export async function trackDiscordDuelMessage(user: string, channelId: string, messageId: string, target: { challengeId: string } | { duelId: string }): Promise<void> {
    await transaction(async tx => {
        if ("challengeId" in target) {
            const challenge = await tx.client.query(`
                SELECT 1 FROM companion_duel_challenges
                WHERE id=$1 AND (challenger=$2 OR challenged=$2) AND expires_at>clock_timestamp()
                  AND (source='discord' OR last_seen>clock_timestamp()-interval '15 seconds')
            `, [target.challengeId, user]);
            if (!challenge.rowCount) throw new BattleRequestError("Challenge is no longer available.", 409);
        } else {
            const duel = await readDuel(tx.client, target.duelId, user);
            if (duel.status !== "active" || duel.expired) throw new BattleRequestError("Battle has ended.", 409);
        }
        await tx.client.query(`
            INSERT INTO companion_duel_discord_messages (channel_id,message_id,owner_id,challenge_id,duel_id)
            VALUES ($1,$2,$3,$4,$5)
        `, [channelId, messageId, user, "challengeId" in target ? target.challengeId : null,
            "duelId" in target ? target.duelId : null]);
    });
}

export async function getDiscordDuelMessages() {
    const result = await getPool().query<{
        channel_id: string; message_id: string; owner_id: string; duel_id: string | null;
        challenge_id: string | null; challenger: string | null; challenged: string | null;
        wager: string | null; expires_at: Date | null;
    }>(`
        SELECT m.*, c.challenger, c.challenged, c.wager::text, c.expires_at
        FROM companion_duel_discord_messages m
        LEFT JOIN companion_duel_challenges c ON c.id=m.challenge_id AND c.expires_at>clock_timestamp()
            AND (c.source='discord' OR c.last_seen>clock_timestamp()-interval '15 seconds')
    `);
    return result.rows;
}

export async function removeDiscordDuelMessage(channelId: string, messageId: string, challengeId: string | null, duelId: string | null): Promise<void> {
    await getPool().query(`
        DELETE FROM companion_duel_discord_messages
        WHERE channel_id=$1 AND message_id=$2 AND challenge_id IS NOT DISTINCT FROM $3::uuid
            AND duel_id IS NOT DISTINCT FROM $4::uuid
    `, [channelId, messageId, challengeId, duelId]);
}
