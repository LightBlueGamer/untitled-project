import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import pg from "pg";

const mocks = vi.hoisted(() => ({ pool: null as pg.Pool | null }));
vi.mock("../src/core/database.js", () => ({
    getPool: () => {
        if (!mocks.pool) throw new Error("Test database is not initialized");
        return mocks.pool;
    },
    getCache: () => ({ del: async () => 1 }),
}));

import { initializeCompanionStorage } from "../src/game/companions/companionStorage.js";
import { initializeItemStorage } from "../src/game/items/itemStorage.js";
import { getLootboxInventory, openLootbox } from "../src/game/items/lootboxStorage.js";
import { getVoteMultiplier, getVoteStatus, initializeVoteStorage, recordVote } from "../src/game/players/voteStorage.js";
import { initializeAssetHighlights } from "../src/game/players/assetHighlights.js";

const databaseUrl = process.env.TEST_POSTGRES_URL;
const integration = databaseUrl ? describe : describe.skip;

integration("vote rewards with PostgreSQL", () => {
    const schema = `test_votes_${process.pid}_${Date.now()}`;
    let admin: pg.Pool;

    beforeAll(async () => {
        admin = new pg.Pool({ connectionString: databaseUrl });
        await admin.query(`CREATE SCHEMA ${schema}`);
        mocks.pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
        await mocks.pool.query("CREATE TABLE players (id TEXT PRIMARY KEY, data JSONB NOT NULL)");
        await initializeAssetHighlights();
        await initializeCompanionStorage();
        await initializeItemStorage();
        await Promise.all([initializeVoteStorage(), initializeVoteStorage()]);
    });

    afterAll(async () => {
        await mocks.pool?.end();
        if (admin) {
            await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
            await admin.end();
        }
    });

    test("deduplicates concurrent deliveries and awards streaks, milestones and separate crates", async () => {
        const now = Date.now();
        const first = { id: "1", playerId: "123", createdAt: new Date(now - 9 * 12 * 60 * 60 * 1000) };
        const results = await Promise.all(Array.from({ length: 5 }, () => recordVote(first)));
        expect(results.filter(result => result !== "duplicate"))
            .toEqual([{ crateCount: 1, multiplier: 1.01, durationMinutes: 60 }]);
        for (let i = 1; i < 10; i++) {
            await recordVote({ ...first, id: String(i + 1), createdAt: new Date(now - (9 - i) * 12 * 60 * 60 * 1000) });
        }
        expect(await getVoteStatus("123")).toMatchObject({ total_votes: 10, streak: 10, boost_multiplier: 1.12, boost_active: true });
        expect(await getVoteMultiplier("123")).toBeCloseTo(1.12);
        const crates = (await getLootboxInventory("123")).boxes;
        expect(crates).toHaveLength(11);
        expect(crates.every(crate => crate.kind === "vote" && /^vote-\d+$/.test(crate.id))).toBe(true);

        await mocks.pool!.query(`INSERT INTO players (id, data) VALUES ('123', '{"name":"Test"}')`);
        await mocks.pool!.query("UPDATE player_vote_crates SET pending_reward = $2 WHERE id = $1",
            [crates[0].id.slice("vote-".length), JSON.stringify({ type: "item", key: "wild_berries" })]);
        expect(await openLootbox("123", crates[0].id)).toMatchObject({ status: "opened", kind: "vote", previouslyPending: true });
        expect((await getLootboxInventory("123")).boxes).toHaveLength(10);
        expect((await mocks.pool!.query("SELECT quantity FROM player_items WHERE player_id = '123' AND item_key = 'wild_berries'")).rows[0].quantity).toBe(1);
        expect((await mocks.pool!.query("SELECT count(*)::int AS count FROM player_lootboxes")).rows[0].count).toBe(0);

        await recordVote({ ...first, id: "11", createdAt: new Date(now + 36 * 60 * 60 * 1000) });
        expect(await getVoteStatus("123")).toMatchObject({ total_votes: 11, streak: 1, boost_multiplier: 1.01 });
        await mocks.pool!.query("UPDATE player_votes SET boost_expires_at = now() WHERE player_id = $1", ["123"]);
        expect(await getVoteStatus("123")).toMatchObject({ boost_active: false });
        expect(await getVoteMultiplier("123")).toBe(1);
    });
});
