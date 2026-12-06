import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import pg from "pg";
import { createClient } from "redis";

const mocks = vi.hoisted(() => ({
    pool: null as pg.Pool | null,
    cache: null as ReturnType<typeof createClient> | null,
}));
vi.mock("../src/core/database.js", () => ({
    getPool: () => {
        if (!mocks.pool) throw new Error("Test database is not initialized");
        return mocks.pool;
    },
    getCache: () => {
        if (!mocks.cache) throw new Error("Test Redis is not initialized");
        return mocks.cache;
    },
}));

import { getCompanionAura, recordCompanionActivity } from "../src/bot/companionAura.js";

const databaseUrl = process.env.TEST_POSTGRES_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const integration = databaseUrl && redisUrl ? describe : describe.skip;

integration("channel companion aura", () => {
    const schema = `test_aura_${process.pid}_${Date.now()}`;
    const channel = `${schema}-channel`;
    const otherChannel = `${schema}-other`;
    let admin: pg.Pool;

    beforeAll(async () => {
        admin = new pg.Pool({ connectionString: databaseUrl });
        await admin.query(`CREATE SCHEMA ${schema}`);
        mocks.pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
        await mocks.pool.query("CREATE TABLE players (id TEXT PRIMARY KEY, data JSONB NOT NULL)");
        await mocks.pool.query(`INSERT INTO players (id, data) VALUES
            ('a', '{"equippedCompanions":["glimmerfox"]}'),
            ('b', '{"equippedCompanion":"prismoth"}'),
            ('c', '{"equippedCompanions":["glimmerfox~rainbow"]}'),
            ('d', '{"equippedCompanions":["prismoth~rainbow"]}'),
            ('other', '{"equippedCompanions":["mossprout", "retired"]}')`);
        mocks.cache = createClient({ url: redisUrl });
        await mocks.cache.connect();
    });

    afterAll(async () => {
        if (mocks.cache?.isOpen) {
            await mocks.cache.del([`companion:aura:${channel}`, `companion:aura:${otherChannel}`]);
            await mocks.cache.close();
        }
        await mocks.pool?.end();
        if (admin) {
            await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
            await admin.end();
        }
    });

    test("tracks distinct active players, current equipment, variants, the cap, and expiry per channel", async () => {
        expect(await getCompanionAura(channel)).toBe(1);
        await recordCompanionActivity(channel, "a");
        await recordCompanionActivity(channel, "a");
        expect(await mocks.cache!.zCard(`companion:aura:${channel}`)).toBe(1);
        expect(await getCompanionAura(channel)).toBe(1.25);
        expect(await mocks.cache!.ttl(`companion:aura:${channel}`)).toBeGreaterThan(0);
        expect(await mocks.cache!.ttl(`companion:aura:${channel}`)).toBeLessThanOrEqual(300);

        await recordCompanionActivity(channel, "b");
        await recordCompanionActivity(channel, "c");
        expect(await getCompanionAura(channel)).toBeCloseTo(1.25 * 1.5 * 1.5);
        await recordCompanionActivity(channel, "d");
        await recordCompanionActivity(channel, "other");
        await recordCompanionActivity(channel, "no-profile");
        expect(await getCompanionAura(channel)).toBe(5);
        expect(await getCompanionAura(otherChannel)).toBe(1);
        await recordCompanionActivity(otherChannel, "a");
        expect(await getCompanionAura(otherChannel)).toBe(1.25);

        const key = `companion:aura:${channel}`;
        await mocks.cache!.zAdd(key, [
            { value: "a", score: Date.now() - 299_000 },
            { value: "d", score: Date.now() - 300_001 },
        ]);
        expect(await getCompanionAura(channel)).toBeCloseTo(1.25 * 1.5 * 1.5);
        await mocks.cache!.zAdd(key, { value: "a", score: Date.now() - 300_001 });
        expect(await getCompanionAura(channel)).toBeCloseTo(1.5 * 1.5);
        await mocks.pool!.query(`UPDATE players SET data = '{"equippedCompanions":[]}' WHERE id = 'b'`);
        expect(await getCompanionAura(channel)).toBe(1.5);
        await recordCompanionActivity(channel, "other");
        expect(await mocks.cache!.zScore(key, "a")).toBeNull();
        expect(await mocks.cache!.zScore(key, "d")).toBeNull();
        await mocks.pool!.query(`UPDATE players SET data = '{"equippedCompanions":["glimmerfox","prismoth"]}' WHERE id = 'a'`);
        await recordCompanionActivity(channel, "a");
        expect(await getCompanionAura(channel)).toBeCloseTo(1.25 * 1.5 * 1.5);
    });
});
