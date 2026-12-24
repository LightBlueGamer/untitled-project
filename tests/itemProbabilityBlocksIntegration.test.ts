import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { PriceHistoryRange } from "../src/game/items/itemPriceHistory.js";

const recordOpsEvent = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../src/core/opsEvents.js", async original => ({
    ...await original<typeof import("../src/core/opsEvents.js")>(), recordOpsEvent,
}));

const databaseUrl = process.env.PRICE_HISTORY_TEST_DATABASE_URL;
const tables = ["item_probability_blocks", "item_probability_block_copies"] as const;

describe.skipIf(!databaseUrl)("packed item probabilities PostgreSQL", () => {
    let db: typeof import("../src/core/database.js");
    let history: typeof import("../src/game/items/itemPriceHistory.js");
    let packed: typeof import("../src/game/items/itemProbabilityBlocks.js");

    beforeAll(async () => {
        process.env.POSTGRES_URL = databaseUrl;
        process.env.REDIS_URL = "redis://127.0.0.1:1";
        db = await import("../src/core/database.js");
        history = await import("../src/game/items/itemPriceHistory.js");
        packed = await import("../src/game/items/itemProbabilityBlocks.js");
        await db.initDatabase();
        await db.pool.query("CREATE EXTENSION IF NOT EXISTS pg_buffercache");
    });
    afterAll(async () => { await db.pool.end(); });
    beforeEach(async () => {
        vi.unstubAllEnvs();
        await db.pool.query(`TRUNCATE ${tables.join(", ")}, item_scavenge_probability_samples, item_circulation_history,
            item_circulation_samples, item_price_history, item_price_samples`);
        await db.pool.query(`INSERT INTO item_price_samples
            SELECT time FROM generate_series(date_trunc('hour', now()) - interval '9 days', date_trunc('minute', now()), interval '1 minute') AS time
            WHERE EXTRACT(EPOCH FROM time)::bigint / 60 % 997 <> 0`);
        await db.pool.query(`INSERT INTO item_price_history SELECT key, MIN(sampled_at), 18
            FROM item_price_samples CROSS JOIN unnest(ARRAY['iron_ore', 'wild_berries']) AS key GROUP BY key`);
        await db.pool.query("INSERT INTO item_circulation_samples SELECT sampled_at FROM item_price_samples");
        await db.pool.query("INSERT INTO item_circulation_history SELECT 'iron_ore', MIN(sampled_at), 100, false FROM item_price_samples");
        await db.pool.query(`INSERT INTO item_scavenge_probability_samples (sampled_at, probabilities)
            SELECT sampled_at, jsonb_strip_nulls(jsonb_build_object(
                'iron_ore', random(), 'noise', random(), 'padding', random(),
                'wild_berries', CASE WHEN sampled_at > now() - interval '4 days' THEN random() END))
            FROM item_price_samples
            WHERE sampled_at > now() - interval '8 days 12 hours' AND EXTRACT(EPOCH FROM sampled_at)::bigint / 60 % 1009 <> 0`);
        recordOpsEvent.mockClear();
    });

    const charts = async (now: number) => {
        vi.useFakeTimers({ now, toFake: ["Date"] });
        try {
            const results = [];
            for (const key of ["iron_ore", "wild_berries"]) {
                for (const range of ["1h", "1d", "1w", "1m", "1y", "all"] as PriceHistoryRange[]) results.push(await history.getItemPriceHistory(key, range));
            }
            return results;
        } finally {
            vi.useRealTimers();
        }
    };
    const count = async (table: string) => (await db.pool.query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM ${table}`)).rows[0].count;
    const stored = async (table: string) => (await db.pool.query(`SELECT hour, first_at, minutes::text, encode(data, 'hex') AS data, checksum FROM ${table} ORDER BY hour`)).rows;
    const alerts = () => recordOpsEvent.mock.calls.map(call => (call as unknown as [{ title: string }])[0].title);
    const middleHour = "(SELECT hour FROM item_probability_blocks ORDER BY hour OFFSET 100 LIMIT 1)";
    const breakPages = async (relation: string) => {
        await db.pool.query("CHECKPOINT");
        await db.pool.query("SELECT pg_buffercache_evict_relation($1::regclass)", [relation]);
        const path = (await db.pool.query<{ path: string }>("SELECT current_setting('data_directory') || '/' || pg_relation_filepath($1::regclass) AS path", [relation])).rows[0].path;
        await db.pool.query(`COPY (SELECT 1) TO PROGRAM 'dd if=/dev/urandom of=${path} bs=1 seek=4000 count=64 conv=notrunc 2>/dev/null'`);
    };

    test("charts stay identical after packing and after removing the originals", async () => {
        const now = Date.now();
        const before = await charts(now);
        const originals = await count("item_scavenge_probability_samples");
        await packed.maintainItemProbabilities(now);
        expect(await count("item_scavenge_probability_samples")).toBe(originals);
        expect(await stored(tables[0])).toEqual(await stored(tables[1]));
        expect(await count(tables[0])).toBeGreaterThan(200);
        expect(await charts(now)).toEqual(before);
        vi.stubEnv("ITEM_STATS_REMOVE_PACKED", "true");
        await packed.maintainItemProbabilities(now);
        const oldest = (await db.pool.query<{ at: Date }>("SELECT MIN(sampled_at) AS at FROM item_scavenge_probability_samples")).rows[0].at;
        expect(oldest.getTime()).toBeGreaterThanOrEqual(now - packed.KEEP_ORIGINALS_MS - 60 * 60_000);
        expect(await count("item_scavenge_probability_samples")).toBeLessThan(originals);
        expect(await charts(now)).toEqual(before);
        await packed.removePackedOriginals(now + packed.KEEP_ORIGINALS_MS);
        expect(await charts(now)).toEqual(before);
        expect(alerts()).toEqual([]);
    });

    test("does not touch the unfinished hour", async () => {
        const now = Date.now();
        await packed.packItemProbabilities(now);
        const newest = (await db.pool.query<{ hour: Date }>("SELECT MAX(hour) AS hour FROM item_probability_blocks")).rows[0].hour;
        expect(newest.getTime() + 60 * 60_000).toBeLessThanOrEqual(now - 5 * 60_000);
    });

    test("restores damaged and missing copies exactly", async () => {
        const now = Date.now();
        await packed.packItemProbabilities(now);
        const good = await stored(tables[0]);
        await db.pool.query("TRUNCATE item_scavenge_probability_samples");
        for (const damage of [
            `UPDATE ${tables[0]} SET data = set_byte(data, 40, get_byte(data, 40) # 1) WHERE hour = ${middleHour}`,
            `UPDATE ${tables[1]} SET checksum = 'wrong' WHERE hour = ${middleHour}`,
            `UPDATE ${tables[1]} SET minutes = minutes # 4 WHERE hour = ${middleHour}`,
            `DELETE FROM ${tables[1]} WHERE hour = ${middleHour}`,
        ]) {
            expect((await db.pool.query(damage)).rowCount).toBe(1);
            recordOpsEvent.mockClear();
            expect(await packed.checkPackedProbabilities()).toEqual([expect.objectContaining({ result: "repaired" })]);
            expect(alerts()).toEqual(["Damaged item statistics were repaired"]);
            for (const table of tables) expect(await stored(table)).toEqual(good);
        }
        expect(await packed.checkPackedProbabilities()).toEqual([]);
    });

    test("a chart uses the good copy and repairs the damaged one", async () => {
        const now = Date.now();
        await packed.packItemProbabilities(now);
        const good = await stored(tables[0]);
        await packed.removePackedOriginals(now + packed.KEEP_ORIGINALS_MS);
        const before = await charts(now);
        await db.pool.query(`UPDATE ${tables[0]} SET data = '\\x0102'`);
        expect(await charts(now)).toEqual(before);
        await vi.waitFor(() => expect(alerts()).toContain("Damaged item statistics were repaired"), 20_000);
        await packed.checkPackedProbabilities();
        expect(await stored(tables[0])).toEqual(good);
    });

    test("rebuilds a copy whose database pages cannot be read", async () => {
        const now = Date.now();
        await packed.packItemProbabilities(now);
        const good = await stored(tables[0]);
        await packed.removePackedOriginals(now + packed.KEEP_ORIGINALS_MS);
        const before = await charts(now);
        for (const table of tables) {
            const toast = (await db.pool.query<{ name: string }>("SELECT reltoastrelid::regclass::text AS name FROM pg_class WHERE oid = $1::regclass", [table])).rows[0].name;
            for (const relation of [table, toast]) {
                await breakPages((await db.pool.query<{ name: string }>("SELECT $1::regclass::text AS name", [relation])).rows[0].name);
                await expect(stored(table)).rejects.toThrow(/invalid page/);
                expect(await charts(now)).toEqual(before);
                await packed.checkPackedProbabilities();
                expect(await stored(table)).toEqual(good);
                expect(await charts(now)).toEqual(before);
            }
        }
        expect(alerts()).toContain("Damaged item statistics were repaired");
        expect(alerts()).not.toContain("Item statistics need restoring from a backup");
    });

    test("uses the originals when both copies are damaged, and alerts when they are gone", async () => {
        const now = Date.now();
        await packed.packItemProbabilities(now);
        const good = await stored(tables[0]);
        const breakBoth = async () => {
            for (const table of tables) await db.pool.query(`UPDATE ${table} SET data = '\\x01' WHERE hour = $1`, [good[100].hour]);
        };
        await breakBoth();
        expect(await packed.checkPackedProbabilities()).toEqual([{ hour: good[100].hour.getTime(), result: "repaired" }]);
        for (const table of tables) expect(await stored(table)).toEqual(good);
        await db.pool.query("TRUNCATE item_scavenge_probability_samples");
        await breakBoth();
        expect(await packed.checkPackedProbabilities()).toEqual([{ hour: good[100].hour.getTime(), result: "lost" }]);
        expect(alerts()).toContain("Item statistics need restoring from a backup");
        expect(await count(tables[0])).toBe(good.length);
    });

    test("never removes originals that are not stored correctly twice", async () => {
        const now = Date.now();
        const later = now + packed.KEEP_ORIGINALS_MS;
        await packed.packItemProbabilities(now);
        const hours = (await stored(tables[0])).map(row => row.hour as Date);
        await db.pool.query(`UPDATE ${tables[1]} SET data = '\\x01' WHERE hour = $1`, [hours[3]]);
        await db.pool.query(`DELETE FROM ${tables[0]} WHERE hour = $1`, [hours[5]]);
        await db.pool.query("UPDATE item_scavenge_probability_samples SET probabilities = '{\"iron_ore\":0.5}' WHERE sampled_at = (SELECT MIN(sampled_at) FROM item_scavenge_probability_samples WHERE sampled_at >= $1)", [hours[7]]);
        await expect(packed.removePackedOriginals(later)).rejects.toThrow("Could not remove the originals of 3 of");
        const kept = await db.pool.query<{ hour: Date }>(`SELECT DISTINCT date_trunc('hour', sampled_at, 'UTC') AS hour
            FROM item_scavenge_probability_samples WHERE sampled_at < $1 ORDER BY hour`, [new Date(hours.at(-1)!.getTime())]);
        expect(kept.rows.map(row => row.hour)).toEqual([hours[3], hours[5], hours[7]]);
    });

    test("leaves an hour alone when its values cannot be packed exactly", async () => {
        const now = Date.now();
        await db.pool.query("UPDATE item_scavenge_probability_samples SET probabilities = '{\"iron_ore\":\"broken\"}' WHERE sampled_at = (SELECT MIN(sampled_at) FROM item_scavenge_probability_samples)");
        const originals = await count("item_scavenge_probability_samples");
        await expect(packed.packItemProbabilities(now)).rejects.toThrow("Could not pack 1 of");
        await expect(packed.removePackedOriginals(now)).rejects.toThrow("Could not remove the originals of 1 of");
        expect(await count("item_scavenge_probability_samples")).toBeLessThan(originals);
        expect((await db.pool.query("SELECT 1 FROM item_scavenge_probability_samples WHERE probabilities ->> 'iron_ore' = 'broken'")).rowCount).toBe(1);
    });
});
