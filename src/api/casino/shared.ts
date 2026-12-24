import type { RequestHandler } from "express";
import type { PoolClient } from "pg";
import { getPool } from "../../core/database.js";
import Player from "../../classes/Player.js";
import { debugLog } from "../../web/debugSettings.js";
import { recordCashbackResult } from "../../game/casino/cashback.js";

// Stats must never break a game, so failures are only logged.
export async function recordBets(
    userId: string,
    game: "plinko" | "blackjack" | "bills" | "poker" | "painiataro",
    rounds: { bet: number; payout: number }[],
    username?: string,
    cashbackRate?: number,
): Promise<void> {
    debugLog("gambling", "global", `Player ${userId}, ${game}: ${rounds.length} round(s), wager ${rounds.reduce((sum, round) => sum + round.bet, 0)}, payout ${rounds.reduce((sum, round) => sum + round.payout, 0)}`,
        { userId, username, guild: "Website", channel: "Casino" });
    try {
        await getPool().query(
            `INSERT INTO casino_bets (user_id, game, bet, payout)
             SELECT $1, $2, bet, payout
             FROM unnest($3::bigint[], $4::bigint[]) AS t(bet, payout)`,
            [userId, game, rounds.map((r) => r.bet), rounds.map((r) => r.payout)],
        );
    } catch (error) {
        console.error("Failed to record casino bets:", error);
    }
    if (cashbackRate === undefined) return;
    try {
        await recordCashbackResult(userId, rounds.reduce((sum, round) => sum + round.bet - round.payout, 0), cashbackRate);
    } catch (error) {
        console.error("Failed to record casino cashback:", error);
    }
}

// Applies a balance change only if the balance is at least `required`; returns the new balance or null.
export async function adjustBalance(
    userId: string,
    delta: number,
    required: number,
    client?: PoolClient,
): Promise<number | null> {
    const result = await (client ?? getPool()).query<{ balance: string }>(
        `UPDATE players
         SET data = jsonb_set(
             data,
             '{balance}',
             to_jsonb((data->>'balance')::numeric + $2::numeric)
         )
         WHERE id = $1 AND (data->>'balance')::numeric >= $3::numeric
         RETURNING data->>'balance' AS balance`,
        [userId, delta, required],
    );
    if (result.rowCount === 0) {
        return null;
    }
    if (!client) await Player.invalidate(userId);
    return Number(result.rows[0].balance);
}

export async function currentBalance(userId: string): Promise<number> {
    const result = await getPool().query<{ balance: string }>(
        `SELECT data->>'balance' AS balance FROM players WHERE id = $1`,
        [userId],
    );
    return Number(result.rows[0]?.balance ?? 0);
}

// Serialises a player's requests until the handler has finished. The lock is not released when the
// client disconnects: the handler keeps running, and a second request must not overlap it.
export function lockedPerUser(busy: Set<string>, message: string, handler: RequestHandler): RequestHandler {
    return async (request, response, next) => {
        const userId: string = response.locals.userId;
        if (busy.has(userId)) {
            response.status(429).json({ error: message });
            return;
        }
        busy.add(userId);
        try {
            await handler(request, response, next);
        } finally {
            busy.delete(userId);
        }
    };
}
