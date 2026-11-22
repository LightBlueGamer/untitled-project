import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import pg from "pg";

const mocks = vi.hoisted(() => ({ pool: null as pg.Pool | null }));
vi.mock("../src/database.js", () => ({
    getPool: () => {
        if (!mocks.pool) throw new Error("Battle test database is not initialized");
        return mocks.pool;
    },
}));

import { initializeCompanionStorage } from "../src/companionStorage.js";
import { getBattle, initializeCompanionBattles, startBattle, updateBattle } from "../src/companionBattleStorage.js";
import { initializeCompanionDuels } from "../src/companionDuelStorage.js";

const databaseUrl = process.env.TEST_BATTLE_DATABASE_URL;
describe.skipIf(!databaseUrl)("companion battles with PostgreSQL", () => {
    const schema = `test_battle_${process.pid}_${Date.now()}`;
    let admin: pg.Pool;
    let created = false;
    beforeAll(async () => {
        admin = new pg.Pool({ connectionString: databaseUrl });
        await admin.query(`CREATE SCHEMA ${schema}`);
        created = true;
        mocks.pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
        await mocks.pool.query("CREATE TABLE players (id TEXT PRIMARY KEY, data JSONB NOT NULL)");
        await initializeCompanionStorage();
        await initializeCompanionBattles();
        await initializeCompanionDuels();
        await mocks.pool.query(`INSERT INTO players (id, data) VALUES
            ('owner', '{"name":"Owner"}'), ('other', '{"name":"Other Player"}')`);
        await mocks.pool.query("INSERT INTO player_companions (player_id, companion_key, quantity) VALUES ('owner', 'mossprout', 1)");
        await mocks.pool.query("INSERT INTO player_companion_teams (player_id, members) VALUES ('owner', ARRAY['mossprout'])");
    });
    afterAll(async () => {
        await mocks.pool?.end();
        if (created) await admin.query(`DROP SCHEMA ${schema} CASCADE`);
        await admin?.end();
    });

    test("persists one snapshot and serializes simultaneous starts and moves", async () => {
        const starts = await Promise.allSettled([startBattle("owner"), startBattle("owner")]);
        const successful = starts.filter(result => result.status === "fulfilled");
        expect(successful).toHaveLength(1);
        const current = await getBattle("owner");
        expect(current?.battle.player.team[0].name).toBe("Mossprout");
        expect(current?.battle.opponent).toEqual({ id: "other", name: "Other Player" });
        expect(current?.battle).not.toHaveProperty("botAction");
        const moves = await Promise.allSettled([
            updateBattle("owner", current!.id, 0, { move: "rest" }),
            updateBattle("owner", current!.id, 0, { move: "defend" }),
        ]);
        expect(moves.filter(result => result.status === "fulfilled")).toHaveLength(1);
        const rejected = moves.find(result => result.status === "rejected");
        expect(rejected).toMatchObject({ reason: { status: 409 } });
        expect((await getBattle("owner"))?.revision).toBe(1);
    });
});
