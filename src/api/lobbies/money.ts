import type { PoolClient } from "pg";
import { getPool } from "../../core/database.js";
import Player from "../../classes/Player.js";
import { adjustBalance } from "../casino/shared.js";
import { POKER_BOT_STYLES } from "../../game/casino/pokerBot.js";
import { BILLS_TURN_MS, isBot, lobbies, type Lobby, POKER_NEXT_HAND_MS, POKER_TURN_MS, userLobby } from "./model.js";

export function background(task: Promise<unknown>): void {
    task.catch((error) => console.error("Recording lobby bets failed:", error));
}

let pendingCredits = new Map<string, number>();

export function credit(userId: string, amount: number): void {
    if (amount > 0 && !isBot(userId)) {
        pendingCredits.set(userId, (pendingCredits.get(userId) ?? 0) + amount);
    }
}

async function inTransaction<T>(task: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const result = await task(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
    } finally {
        client.release();
    }
}

export async function chargeEntry(userId: string, lobbyId: string, cost: number): Promise<number | null> {
    const balance = await inTransaction(async client => {
        const balance = await adjustBalance(userId, -cost, cost, client);
        if (balance === null) return null;
        await client.query(
            `INSERT INTO casino_lobby_escrow (lobby_id, user_id, amount) VALUES ($1, $2, $3)
             ON CONFLICT (lobby_id, user_id) DO UPDATE SET amount = casino_lobby_escrow.amount + EXCLUDED.amount`,
            [lobbyId, userId, cost],
        );
        return balance;
    });
    if (balance !== null) await Player.invalidate(userId);
    return balance;
}

export async function refundEntry(userId: string, lobbyId: string, cost: number): Promise<void> {
    await inTransaction(async client => {
        await client.query(`DELETE FROM casino_lobby_escrow WHERE lobby_id = $1 AND user_id = $2`, [lobbyId, userId]);
        await adjustBalance(userId, cost, 0, client);
    });
    await Player.invalidate(userId);
}

// Persistence: lobbies (and the money escrowed in them) survive restarts.
const savedSnapshots = new Map<string, string>();
let saveChain: Promise<void> = Promise.resolve();
let queuedSave: Promise<void> | undefined;

export function persist(): Promise<void> {
    if (queuedSave) return queuedSave;
    const pending = saveChain
        .then(async () => {
            queuedSave = undefined;
            const present = new Set<string>();
            const changed: { id: string; json: string }[] = [];
            const seated: { lobbyId: string; userId: string }[] = [];
            for (const lobby of [...lobbies.values()]) {
                present.add(lobby.id);
                const json = JSON.stringify(lobby);
                if (savedSnapshots.get(lobby.id) === json) continue;
                changed.push({ id: lobby.id, json });
                for (const member of lobby.members) {
                    if (!isBot(member.id)) seated.push({ lobbyId: lobby.id, userId: member.id });
                }
            }
            const removed = [...savedSnapshots.keys()].filter(id => !present.has(id));
            const credits = pendingCredits;
            pendingCredits = new Map();
            if (changed.length === 0 && removed.length === 0 && credits.size === 0) return;
            try {
                await inTransaction(async client => {
                    if (changed.length > 0) {
                        await client.query(
                            `INSERT INTO casino_lobbies (id, data)
                             SELECT * FROM unnest($1::text[], $2::jsonb[])
                             ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`,
                            [changed.map(lobby => lobby.id), changed.map(lobby => lobby.json)],
                        );
                    }
                    if (seated.length > 0) {
                        await client.query(
                            `DELETE FROM casino_lobby_escrow
                             WHERE (lobby_id, user_id) IN (SELECT * FROM unnest($1::text[], $2::text[]))`,
                            [seated.map(seat => seat.lobbyId), seated.map(seat => seat.userId)],
                        );
                    }
                    if (removed.length > 0) {
                        await client.query(`DELETE FROM casino_lobbies WHERE id = ANY($1::text[])`, [removed]);
                    }
                    for (const [userId, amount] of credits) {
                        if (await adjustBalance(userId, amount, 0, client) === null) {
                            console.error(`Lobby payout of ${amount} skipped: player ${userId} not found`);
                        }
                    }
                });
            } catch (error) {
                for (const [userId, amount] of credits) credit(userId, amount);
                throw error;
            }
            for (const { id, json } of changed) savedSnapshots.set(id, json);
            for (const id of removed) savedSnapshots.delete(id);
            await Promise.all([...credits.keys()].map(userId => Player.invalidate(userId)));
        })
        .catch((error) => console.error("Saving lobbies failed:", error));
    queuedSave = pending;
    saveChain = pending;
    return pending;
}

export async function restoreLobbies(): Promise<void> {
    const { rows } = await getPool().query<{ id: string; data: Lobby & { botDifficulty?: unknown } }>(
        `SELECT id, data FROM casino_lobbies`,
    );
    const now = Date.now();
    for (const { data: lobby } of rows) {
        delete lobby.botDifficulty;
        // Give everyone a fresh window to reconnect and act after the downtime.
        for (const member of lobby.members) {
            member.lastSeen = now;
            if (isBot(member.id)) {
                const index = lobby.members.filter(other => isBot(other.id)).indexOf(member);
                member.botStyle ??= POKER_BOT_STYLES[index % POKER_BOT_STYLES.length];
                member.botTemperament ??= (index - 2) * 0.03;
            }
        }
        lobby.bills.deadline = now + BILLS_TURN_MS;
        lobby.poker.deadline = now + POKER_TURN_MS;
        lobby.poker.nextHandAt = now + POKER_NEXT_HAND_MS;
        lobbies.set(lobby.id, lobby);
        savedSnapshots.set(lobby.id, JSON.stringify(lobby));
        if (lobby.status !== "finished") {
            for (const member of lobby.members) {
                if (!member.left && !member.leaving) {
                    userLobby.set(member.id, lobby.id);
                }
            }
        }
    }
    if (rows.length > 0) {
        console.log(`Restored ${rows.length} casino lobbies`);
    }
    await settleEscrow();
}

async function settleEscrow(): Promise<void> {
    const refunded = await inTransaction(async client => {
        const { rows } = await client.query<{ lobby_id: string; user_id: string; amount: string }>(
            `DELETE FROM casino_lobby_escrow RETURNING lobby_id, user_id, amount`,
        );
        const refunds: string[] = [];
        for (const row of rows) {
            if (lobbies.get(row.lobby_id)?.members.some(member => member.id === row.user_id)) continue;
            await adjustBalance(row.user_id, Number(row.amount), 0, client);
            refunds.push(row.user_id);
        }
        return refunds;
    });
    if (refunded.length > 0) {
        console.log(`Refunded ${refunded.length} interrupted lobby entries`);
        await Promise.all(refunded.map(userId => Player.invalidate(userId)));
    }
}
