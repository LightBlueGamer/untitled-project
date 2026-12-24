import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import pg from "pg";

const mocks = vi.hoisted(() => ({ pool: null as pg.Pool | null }));
vi.mock("../src/core/database.js", () => ({
    getPool: () => {
        if (!mocks.pool) throw new Error("Test database is not initialized");
        return mocks.pool;
    },
    getCache: () => ({ del: async () => 1 }),
}));

import casinoCashbackSql from "../src/migrations/0004_casino_cashback.js";
import { getCashbackStatus, recordCashbackResult, tickCasinoCashback } from "../src/game/casino/cashback.js";

const databaseUrl = process.env.TEST_POSTGRES_URL;
const integration = databaseUrl ? describe : describe.skip;

integration("casino cashback with PostgreSQL", () => {
    const schema = `test_cashback_${process.pid}_${Date.now()}`;
    let admin: pg.Pool;
    const balance = async (id: string) =>
        Number((await mocks.pool!.query("SELECT data->>'balance' AS balance FROM players WHERE id = $1", [id])).rows[0].balance);
    const yesterday = async (userId: string) =>
        mocks.pool!.query("UPDATE casino_cashback SET day = day - 1 WHERE user_id = $1", [userId]);

    beforeAll(async () => {
        admin = new pg.Pool({ connectionString: databaseUrl });
        await admin.query(`CREATE SCHEMA ${schema}`);
        mocks.pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
        await mocks.pool.query("CREATE TABLE players (id TEXT PRIMARY KEY, data JSONB NOT NULL)");
        await mocks.pool.query(casinoCashbackSql);
    });

    afterAll(async () => {
        await mocks.pool?.end();
        if (admin) {
            await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
            await admin.end();
        }
    });

    beforeEach(async () => {
        await mocks.pool!.query("DELETE FROM casino_cashback");
        await mocks.pool!.query("DELETE FROM players");
        await mocks.pool!.query(`INSERT INTO players (id, data) VALUES
            ('loser', '{"balance": 100}'), ('whale', '{"balance": 100}'), ('winner', '{"balance": 100}')`);
    });

    test("accumulates the day's net result and keeps the lowest rate seen", async () => {
        await recordCashbackResult("loser", 300, 0.2);
        await recordCashbackResult("loser", -100, 0.1);
        await recordCashbackResult("loser", 200, 0.3);
        expect(await getCashbackStatus("loser", 0.3)).toEqual({
            rate: 0.3, cap: 1000, todayNetLoss: 400, todayCashback: 40, lastPaid: null,
        });
    });

    test("pays finished days once, caps the amount and skips net winners and today", async () => {
        await Promise.all([
            recordCashbackResult("loser", 400, 0.134),
            recordCashbackResult("whale", 1_000_000, 0.9),
            recordCashbackResult("winner", -500, 0.134),
        ]);
        await yesterday("loser");
        await yesterday("whale");
        await yesterday("winner");
        await recordCashbackResult("loser", 1000, 0.134);

        const settled = await Promise.all([tickCasinoCashback(), tickCasinoCashback()]);
        expect(settled[0] + settled[1]).toBe(3);
        expect(await tickCasinoCashback()).toBe(0);

        expect(await balance("loser")).toBe(100 + 53);
        expect(await balance("whale")).toBe(100 + 1000);
        expect(await balance("winner")).toBe(100);
        const status = await getCashbackStatus("loser", 0.134);
        expect(status).toMatchObject({ todayNetLoss: 1000, todayCashback: 134 });
        expect(status.lastPaid).toEqual({ day: expect.any(String), amount: 53 });
        const unpaid = await mocks.pool!.query("SELECT count(*)::int AS count FROM casino_cashback WHERE paid_at IS NULL");
        expect(unpaid.rows[0].count).toBe(1);
    });

    test("skips a missing player without blocking later payouts", async () => {
        const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            await recordCashbackResult("ghost", 500, 0.1);
            await recordCashbackResult("loser", 500, 0.1);
            await yesterday("ghost");
            await yesterday("loser");

            expect(await tickCasinoCashback()).toBe(2);
            expect(await tickCasinoCashback()).toBe(0);
            expect(await balance("loser")).toBe(100 + 50);
            const ghost = await mocks.pool!.query(
                "SELECT paid_amount::int AS amount, paid_at IS NOT NULL AS settled FROM casino_cashback WHERE user_id = 'ghost'",
            );
            expect(ghost.rows[0]).toEqual({ amount: 0, settled: true });
            expect(errorLog).toHaveBeenCalledOnce();
        } finally {
            errorLog.mockRestore();
        }
    });
});
