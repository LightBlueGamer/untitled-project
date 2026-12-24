import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import pg from "pg";

const mocks = vi.hoisted(() => ({ pool: null as pg.Pool | null }));
vi.mock("../src/core/database.js", () => ({
    getPool: () => {
        if (!mocks.pool) throw new Error("Test database is not initialized");
        return mocks.pool;
    },
}));

import { getLeaderboardPage, getTopRanks } from "../src/game/players/rankings.js";

const databaseUrl = process.env.TEST_POSTGRES_URL;
const integration = databaseUrl ? describe : describe.skip;

integration("player rankings with PostgreSQL", () => {
    const schema = `test_rankings_${process.pid}_${Date.now()}`;
    let admin: pg.Pool;
    const add = async (id: string, data: object) =>
        mocks.pool!.query("INSERT INTO players (id, data) VALUES ($1, $2)", [id, data]);

    beforeAll(async () => {
        admin = new pg.Pool({ connectionString: databaseUrl });
        await admin.query(`CREATE SCHEMA ${schema}`);
        mocks.pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
        await mocks.pool.query("CREATE TABLE players (id TEXT PRIMARY KEY, data JSONB NOT NULL)");
    });

    afterAll(async () => {
        await mocks.pool?.end();
        if (admin) {
            await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
            await admin.end();
        }
    });

    beforeEach(async () => {
        await mocks.pool!.query("DELETE FROM players");
    });

    test("gives independent top-three ranks and breaks ties by ID", async () => {
        await add("2", { balance: 100, experience: 20 });
        await add("1", { balance: 100, experience: 5 });
        await add("3", { balance: 50, experience: 15 });
        await add("4", { experience: 10 });
        expect(await getTopRanks("1")).toEqual({ moneyRank: 1, xpRank: null });
        expect(await getTopRanks("2")).toEqual({ moneyRank: 2, xpRank: 1 });
        expect(await getTopRanks("4")).toEqual({ moneyRank: null, xpRank: 3 });
        expect(await getTopRanks("missing")).toEqual({ moneyRank: null, xpRank: null });
    });

    test("orders by prestige, level, experience, balance, then ID and fills in defaults", async () => {
        await add("2", { prestige: 1, level: 2, experience: 5, balance: 50 });
        await add("1", { prestige: 1, level: 2, experience: 5, balance: 50 });
        await add("3", { prestige: 1, level: 2, experience: 5, balance: 51 });
        await add("4", { prestige: 1, level: 2, experience: 6, balance: 0 });
        await add("5", { prestige: 1, level: 3 });
        await add("6", { prestige: 2, level: 1 });
        await add("7", {});
        const board = await getLeaderboardPage("3", 0);
        expect(board.entries.map(player => player.id)).toEqual(["6", "5", "4", "3", "1", "2", "7"]);
        expect(board).toMatchObject({ page: 0, pages: 1, userRank: 4 });
        expect(board.entries[6]).toEqual({ id: "7", name: "7", prestigeLevel: 0, level: 1, experience: 0, balance: 0 });
    });

    test("clamps pages and jumps to the user's page", async () => {
        expect(await getLeaderboardPage("1", 4, true)).toEqual({ entries: [], page: 0, pages: 1, userRank: null });
        for (let index = 0; index < 23; index++) await add(String(100 + index), { name: `Player ${index + 1}`, balance: 23 - index });
        const mine = await getLeaderboardPage("122", 0, true);
        expect(mine).toMatchObject({ page: 2, pages: 3, userRank: 23 });
        expect(mine.entries.map(player => player.name)).toEqual(["Player 21", "Player 22", "Player 23"]);
        expect(await getLeaderboardPage("109", 2, true)).toMatchObject({ page: 0, userRank: 10 });
        expect(await getLeaderboardPage("missing", 1, true)).toMatchObject({ page: 1, userRank: null });
        expect((await getLeaderboardPage("122", -1)).page).toBe(0);
        expect((await getLeaderboardPage("122", Number.MAX_SAFE_INTEGER)).page).toBe(2);
        expect((await getLeaderboardPage("122", 1)).entries).toHaveLength(10);
    });
});
