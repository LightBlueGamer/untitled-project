import { getPool } from "../../core/database.js";

export interface BetaTester {
    userId: string;
    note: string | null;
    createdAt: Date;
}

export async function initializeBetaTesters(): Promise<void> {
    await getPool().query(`
        CREATE TABLE IF NOT EXISTS beta_testers (
            user_id TEXT PRIMARY KEY,
            note TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )`);
}

export async function isBetaTester(userId: string): Promise<boolean> {
    const result = await getPool().query<{ exists: boolean }>(
        "SELECT EXISTS(SELECT 1 FROM beta_testers WHERE user_id=$1) AS exists",
        [userId],
    );
    return Boolean(result.rows?.[0]?.exists);
}

export async function listBetaTesters(): Promise<BetaTester[]> {
    const result = await getPool().query<{ user_id: string; note: string | null; created_at: Date }>(
        "SELECT user_id, note, created_at FROM beta_testers ORDER BY created_at DESC, user_id",
    );
    return result.rows.map(row => ({
        userId: row.user_id,
        note: row.note,
        createdAt: row.created_at,
    }));
}

export async function addBetaTester(userId: string, note: string | null): Promise<BetaTester> {
    const result = await getPool().query<{ user_id: string; note: string | null; created_at: Date }>(
        `INSERT INTO beta_testers (user_id, note)
         VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET note=EXCLUDED.note
         RETURNING user_id, note, created_at`,
        [userId, note],
    );
    return { userId: result.rows[0].user_id, note: result.rows[0].note, createdAt: result.rows[0].created_at };
}

export async function removeBetaTester(userId: string): Promise<boolean> {
    const result = await getPool().query("DELETE FROM beta_testers WHERE user_id=$1", [userId]);
    return (result.rowCount ?? 0) > 0;
}
