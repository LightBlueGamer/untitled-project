import type { PoolClient } from "pg";
import { getPool } from "../../core/database.js";
import Player from "../../classes/Player.js";

export const casinoCashbackDailyCap = 1000;
export const casinoCashbackMaxRate = 0.5;

const today = "(now() AT TIME ZONE 'UTC')::date";

export function cashbackAmount(netLoss: number, rate: number): number {
    if (!(netLoss > 0) || !(rate > 0)) return 0;
    return Math.min(casinoCashbackDailyCap, Math.floor(netLoss * Math.min(rate, casinoCashbackMaxRate)));
}

export async function recordCashbackResult(userId: string, netLoss: number, rate: number): Promise<void> {
    if (!Number.isSafeInteger(netLoss) || !Number.isFinite(rate)) throw new Error("Invalid cashback result");
    await getPool().query(
        `INSERT INTO casino_cashback (user_id, day, net_loss, rate)
         VALUES ($1, ${today}, $2, $3)
         ON CONFLICT (user_id, day) DO UPDATE SET
             net_loss = casino_cashback.net_loss + EXCLUDED.net_loss,
             rate = LEAST(casino_cashback.rate, EXCLUDED.rate)`,
        [userId, netLoss, Math.max(0, Math.min(rate, casinoCashbackMaxRate))],
    );
}

export interface CashbackStatus {
    rate: number;
    cap: number;
    todayNetLoss: number;
    todayCashback: number;
    lastPaid: { day: string; amount: number } | null;
}

export async function getCashbackStatus(userId: string, rate: number): Promise<CashbackStatus> {
    const result = await getPool().query<{ day: string; net_loss: string; rate: number; paid_amount: string | null; is_today: boolean }>(
        `(SELECT to_char(day, 'YYYY-MM-DD') AS day, net_loss::text, rate, paid_amount::text, true AS is_today
          FROM casino_cashback WHERE user_id = $1 AND day = ${today})
         UNION ALL
         (SELECT to_char(day, 'YYYY-MM-DD'), net_loss::text, rate, paid_amount::text, false
          FROM casino_cashback WHERE user_id = $1 AND paid_amount > 0 ORDER BY day DESC LIMIT 1)`,
        [userId],
    );
    const current = result.rows.find(row => row.is_today);
    const paid = result.rows.find(row => !row.is_today);
    const todayNetLoss = Number(current?.net_loss ?? 0);
    const activeRate = Math.min(rate, casinoCashbackMaxRate, current?.rate ?? Infinity);
    return {
        rate: Math.max(0, Math.min(rate, casinoCashbackMaxRate)),
        cap: casinoCashbackDailyCap,
        todayNetLoss,
        todayCashback: cashbackAmount(todayNetLoss, activeRate),
        lastPaid: paid ? { day: paid.day, amount: Number(paid.paid_amount) } : null,
    };
}

async function settleOne(client: PoolClient): Promise<{ userId: string; amount: number } | null> {
    const due = await client.query<{ user_id: string; day: Date; net_loss: string; rate: number }>(
        `SELECT user_id, day, net_loss::text, rate FROM casino_cashback
         WHERE paid_at IS NULL AND day < ${today}
         ORDER BY day, user_id FOR UPDATE SKIP LOCKED LIMIT 1`,
    );
    const row = due.rows[0];
    if (!row) return null;
    let amount = cashbackAmount(Number(row.net_loss), row.rate);
    if (amount > 0) {
        const credited = await client.query(
            `UPDATE players SET data = jsonb_set(data, '{balance}',
                 to_jsonb(COALESCE((data->>'balance')::numeric, 0) + $2::numeric))
             WHERE id = $1`,
            [row.user_id, amount],
        );
        if (!credited.rowCount) {
            console.error(`Skipped casino cashback of ${amount} for missing player ${row.user_id}`);
            amount = 0;
        }
    }
    await client.query(
        "UPDATE casino_cashback SET paid_amount = $3, paid_at = now() WHERE user_id = $1 AND day = $2",
        [row.user_id, row.day, amount],
    );
    return { userId: row.user_id, amount };
}

export async function tickCasinoCashback(limit = 200): Promise<number> {
    let settled = 0;
    while (settled < limit) {
        const client = await getPool().connect();
        let paid: { userId: string; amount: number } | null;
        try {
            await client.query("BEGIN");
            paid = await settleOne(client);
            await client.query("COMMIT");
        } catch (error) {
            await client.query("ROLLBACK");
            throw error;
        } finally {
            client.release();
        }
        if (!paid) return settled;
        settled++;
        if (paid.amount > 0) await Player.invalidate(paid.userId).catch(error => console.error("Failed to invalidate player cache after cashback:", error));
    }
    return settled;
}
