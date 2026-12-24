import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { randomUUID } from "node:crypto";

const databaseUrl = process.env.PRICE_HISTORY_TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)("item price history PostgreSQL", () => {
    let db: typeof import("../src/core/database.js");
    let history: typeof import("../src/game/items/itemPriceHistory.js");

    beforeAll(async () => {
        process.env.POSTGRES_URL = databaseUrl;
        process.env.REDIS_URL = "redis://127.0.0.1:1";
        db = await import("../src/core/database.js");
        history = await import("../src/game/items/itemPriceHistory.js");
        await db.initDatabase();
    });
    afterAll(async () => { await db.pool.end(); });
    beforeEach(async () => { await db.pool.query("TRUNCATE item_probability_blocks, item_probability_block_copies, item_scavenge_probability_samples, item_circulation_history, item_circulation_samples, item_price_history, item_price_samples"); });

    test("samples once per minute even with concurrent workers", async () => {
        await Promise.all(Array.from({ length: 5 }, () => history.sampleItemPrices()));
        await history.sampleItemPrices();
        const samples = await db.pool.query("SELECT COUNT(*)::int AS count FROM item_price_samples");
        const prices = await db.pool.query("SELECT COUNT(*)::int AS count FROM item_price_history WHERE item_key='iron_ore'");
        const { itemPrices } = await import("../src/game/items/itemPricing.js");
        const { getItemCirculation } = await import("../src/game/items/itemStorage.js");
        const result = await history.getItemPriceHistory("iron_ore", "1h");
        expect(samples.rows[0].count).toBe(1);
        expect(prices.rows[0].count).toBe(1);
        expect(result.samples).toHaveLength(1);
        expect(result.samples[0]).toMatchObject({ price: itemPrices(await getItemCirculation()).get("iron_ore"), gapBefore: false });
        expect(result.samples[0]).toMatchObject({ circulation: "0", circulationEstimated: false, circulationGapBefore: false });
        expect((await history.getItemPriceHistory("small_pouch", "1h")).samples[0].circulation).toBeNull();
        expect(result.startedAt).toBe(result.samples[0].at);
    });

    test("reconstructs past probabilities from circulation and records current probabilities including recent drops", async () => {
        await db.pool.query(`INSERT INTO item_price_samples
            SELECT date_trunc('minute', now()) - n * interval '1 minute' FROM unnest(ARRAY[3, 2]) AS n`);
        await db.pool.query("INSERT INTO item_price_history SELECT 'iron_ore', MIN(sampled_at), 18 FROM item_price_samples");
        await db.pool.query("INSERT INTO item_circulation_samples SELECT sampled_at FROM item_price_samples");
        await db.pool.query(`INSERT INTO item_circulation_history
            SELECT 'iron_ore', MIN(sampled_at), 100, false FROM item_price_samples`);
        await db.pool.query(`INSERT INTO item_circulation_history
            SELECT 'iron_ore', MAX(sampled_at), 200, false FROM item_price_samples`);
        await db.pool.query(`INSERT INTO item_recent_scavenge_scores (item_key, score, updated_at)
            VALUES ('iron_ore', 1000, now())
            ON CONFLICT (item_key) DO UPDATE SET score=1000, updated_at=now()`);
        try {
            const { baselineScavengeProbabilities, getItemCirculation, getRecentScavengeScores } = await import("../src/game/items/itemStorage.js");
            const historicalProbability = baselineScavengeProbabilities(new Map([["iron_ore", "100"]]), new Map()).get("iron_ore")!;
            await history.sampleItemPrices();
            const result = await history.getItemPriceHistory("iron_ore", "1h");
            expect(result.samples).toHaveLength(3);
            expect(result.samples[0].probability).toBeCloseTo(historicalProbability);
            expect(result.samples[1].probability).toBeCloseTo(
                baselineScavengeProbabilities(new Map([["iron_ore", "200"]]), new Map()).get("iron_ore")!,
            );
            expect(result.samples[1].probability).toBeLessThan(result.samples[0].probability!);
            const currentProbability = baselineScavengeProbabilities(await getItemCirculation(), await getRecentScavengeScores()).get("iron_ore")!;
            expect(result.samples[2].probability).toBeCloseTo(currentProbability, 6);
            expect(result.samples[2].probability).toBeLessThan(result.samples[0].probability!);
            expect((await history.getItemPriceHistory("small_pouch", "1h")).samples[0].probability).toBeNull();
        } finally {
            await db.pool.query("DELETE FROM item_recent_scavenge_scores WHERE item_key='iron_ore'");
        }
    });

    test("preserves missing probability samples in minute and aggregated history", async () => {
        await db.pool.query(`INSERT INTO item_price_samples
            SELECT date_trunc('hour', now()) - interval '2 hours' + n * interval '1 minute'
            FROM unnest(ARRAY[-1, 0, 1, 2, 3, 4, 5]) AS n`);
        await db.pool.query("INSERT INTO item_price_history SELECT 'iron_ore', MIN(sampled_at), 18 FROM item_price_samples");
        await db.pool.query(`INSERT INTO item_scavenge_probability_samples (sampled_at, probabilities)
            SELECT sampled_at, '{"iron_ore":0.1}'::jsonb FROM item_price_samples
            WHERE sampled_at NOT IN (date_trunc('hour', now()) - interval '119 minutes', date_trunc('hour', now()) - interval '117 minutes')`);
        const minute = await history.getItemPriceHistory("iron_ore", "all");
        expect(minute.samples.filter(sample => sample.probability === null)).toHaveLength(2);
        const day = await history.getItemPriceHistory("iron_ore", "1d");
        expect(day.samples.map(sample => sample.probability)).toEqual([0.1, 0.1, 0.1]);
        expect(day.samples.map(sample => sample.probabilityGapBefore)).toEqual([false, true, false]);
    });

    test("records only changed prices while retaining every sample time", async () => {
        const { itemPrices } = await import("../src/game/items/itemPricing.js");
        const { getItemCirculation } = await import("../src/game/items/itemStorage.js");
        const prices = itemPrices(await getItemCirculation());
        await db.pool.query("INSERT INTO item_price_samples VALUES (date_trunc('minute', now()) - interval '1 minute')");
        await db.pool.query(`INSERT INTO item_price_history VALUES
            ('iron_ore', date_trunc('minute', now()) - interval '1 minute', $1),
            ('wild_berries', date_trunc('minute', now()) - interval '1 minute', $2)`,
        [prices.get("iron_ore"), prices.get("wild_berries")! + 1]);
        await history.sampleItemPrices();
        const counts = await db.pool.query("SELECT item_key, COUNT(*)::int AS count FROM item_price_history WHERE item_key=ANY($1::text[]) GROUP BY item_key ORDER BY item_key", [["iron_ore", "wild_berries"]]);
        expect(counts.rows).toEqual([{ item_key: "iron_ore", count: 1 }, { item_key: "wild_berries", count: 2 }]);
        const unchanged = await history.getItemPriceHistory("iron_ore", "1h");
        expect(unchanged.samples).toHaveLength(2);
        expect(unchanged.samples.map(sample => sample.price)).toEqual([prices.get("iron_ore"), prices.get("iron_ore")]);
        const changed = await history.getItemPriceHistory("wild_berries", "1h");
        expect(changed.samples.map(sample => sample.price)).toEqual([prices.get("wild_berries")! + 1, prices.get("wild_berries")]);
    });

    test("marks gaps inside aggregated buckets and limits long-range results", async () => {
        await db.pool.query(`INSERT INTO item_price_samples
            SELECT date_trunc('hour', now()) - interval '2 hours' + minutes * interval '1 minute'
            FROM unnest(ARRAY[-1, 0, 1, 4, 5]) AS minutes`);
        await db.pool.query(`INSERT INTO item_price_history
            SELECT 'iron_ore', MIN(sampled_at), 18 FROM item_price_samples`);
        const day = await history.getItemPriceHistory("iron_ore", "1d");
        expect(day.samples).toHaveLength(3);
        expect(day.samples.map(sample => sample.gapBefore)).toEqual([false, true, false]);
        expect(day.samples.every(sample => sample.price === 18)).toBe(true);
        const hour = await history.getItemPriceHistory("iron_ore", "1h");
        expect(hour.startedAt).not.toBeNull();
        expect(hour.samples).toEqual([]);

        await db.pool.query(`INSERT INTO item_price_samples
            SELECT date_trunc('minute', now()) - n * interval '1 minute'
            FROM generate_series(1, 10000) AS n ON CONFLICT DO NOTHING`);
        await db.pool.query(`INSERT INTO item_price_history
            SELECT 'iron_ore', MIN(sampled_at), 17 FROM item_price_samples`);
        const all = await history.getItemPriceHistory("iron_ore", "all");
        expect(all.samples.length).toBeLessThanOrEqual(242);
        expect((await history.getItemPriceHistory("unrecorded", "all"))).toEqual({ range: "all", startedAt: null, samples: [] });
    });

    test("backfills an estimated starting count once, even if price was already sampled this minute", async () => {
        const playerId = `price-history-${randomUUID()}`;
        await db.pool.query("INSERT INTO players (id, data) VALUES ($1, $2::jsonb)", [playerId, JSON.stringify({ name: playerId, balance: 0 })]);
        try {
            await db.pool.query("INSERT INTO player_items (player_id, item_key, quantity) VALUES ($1, 'iron_ore', 7), ($1, 'small_pouch', 5)", [playerId]);
            await db.pool.query(`INSERT INTO item_price_samples
                SELECT date_trunc('minute', now()) - n * interval '1 minute' FROM unnest(ARRAY[3, 2, 0]) AS n`);
            await db.pool.query(`INSERT INTO item_price_history
                SELECT 'iron_ore', MIN(sampled_at), 18 FROM item_price_samples`);
            await history.sampleItemPrices();
            await history.sampleItemPrices();
            const result = await history.getItemPriceHistory("iron_ore", "1h");
            expect(result.samples.map(sample => [sample.circulation, sample.circulationEstimated]))
                .toEqual([["7", true], ["7", true], ["7", false]]);
            const stored = await db.pool.query("SELECT quantity::text, estimated FROM item_circulation_history WHERE item_key='iron_ore' ORDER BY sampled_at");
            expect(stored.rows).toEqual([{ quantity: "7", estimated: true }, { quantity: "7", estimated: false }]);
            expect(result.samples[0].at).toBe(result.startedAt);
            expect((await history.getItemPriceHistory("iron_ore", "1d")).samples[0].at).toBe(result.startedAt);
            expect((await db.pool.query("SELECT 1 FROM item_circulation_history WHERE item_key='small_pouch'")).rows).toEqual([]);
        } finally {
            await db.pool.query("DELETE FROM player_items WHERE player_id=$1", [playerId]);
            await db.pool.query("DELETE FROM players WHERE id=$1", [playerId]);
        }
    });

    test("does not invent circulation samples after recording has started", async () => {
        await db.pool.query(`INSERT INTO item_price_samples
            SELECT date_trunc('minute', now()) - n * interval '1 minute' FROM generate_series(1, 4) AS n`);
        await db.pool.query(`INSERT INTO item_price_history
            SELECT 'iron_ore', MIN(sampled_at), 18 FROM item_price_samples`);
        await db.pool.query(`INSERT INTO item_circulation_samples
            SELECT sampled_at FROM item_price_samples
            WHERE sampled_at IN (date_trunc('minute', now()) - interval '4 minutes', date_trunc('minute', now()) - interval '1 minute')`);
        await db.pool.query(`INSERT INTO item_circulation_history
            SELECT 'iron_ore', MIN(sampled_at), 7, false FROM item_circulation_samples`);
        const hour = await history.getItemPriceHistory("iron_ore", "1h");
        expect(hour.samples.map(sample => sample.circulation)).toEqual(["7", null, null, "7"]);
        expect(hour.samples[1].circulationGapBefore).toBe(true);
    });

    test("records changed circulation while preserving unchanged counts", async () => {
        const playerId = `price-history-${randomUUID()}`;
        await db.pool.query("INSERT INTO players (id, data) VALUES ($1, $2::jsonb)", [playerId, JSON.stringify({ name: playerId, balance: 0 })]);
        try {
            await db.pool.query("INSERT INTO player_items (player_id, item_key, quantity) VALUES ($1, 'iron_ore', 7), ($1, 'wild_berries', 3)", [playerId]);
            await db.pool.query("INSERT INTO item_price_samples VALUES (date_trunc('minute', now()) - interval '1 minute')");
            await db.pool.query("INSERT INTO item_circulation_samples SELECT sampled_at FROM item_price_samples");
            await db.pool.query(`INSERT INTO item_price_history
                SELECT key, sampled_at, 18 FROM item_price_samples CROSS JOIN unnest(ARRAY['iron_ore', 'wild_berries']) AS key`);
            await db.pool.query(`INSERT INTO item_circulation_history
                SELECT key, sampled_at, 3, false FROM item_price_samples CROSS JOIN unnest(ARRAY['iron_ore', 'wild_berries']) AS key`);
            await history.sampleItemPrices();
            await history.sampleItemPrices();
            expect((await history.getItemPriceHistory("iron_ore", "1h")).samples.map(sample => sample.circulation)).toEqual(["3", "7"]);
            expect((await history.getItemPriceHistory("wild_berries", "1h")).samples.map(sample => sample.circulation)).toEqual(["3", "3"]);
            const rows = await db.pool.query("SELECT item_key, COUNT(*)::int AS count FROM item_circulation_history WHERE item_key=ANY($1::text[]) GROUP BY item_key ORDER BY item_key", [["iron_ore", "wild_berries"]]);
            expect(rows.rows).toEqual([{ item_key: "iron_ore", count: 2 }, { item_key: "wild_berries", count: 1 }]);
        } finally {
            await db.pool.query("DELETE FROM player_items WHERE player_id=$1", [playerId]);
            await db.pool.query("DELETE FROM players WHERE id=$1", [playerId]);
        }
    });

    test("breaks an aggregated circulation line when a count sample is missing within its bucket", async () => {
        await db.pool.query(`INSERT INTO item_price_samples
            SELECT date_trunc('hour', now()) - interval '2 hours' + n * interval '1 minute'
            FROM unnest(ARRAY[-1, 0, 1, 2, 3, 4, 5]) AS n`);
        await db.pool.query("INSERT INTO item_price_history SELECT 'iron_ore', MIN(sampled_at), 18 FROM item_price_samples");
        await db.pool.query(`INSERT INTO item_circulation_samples
            SELECT sampled_at FROM item_price_samples
            WHERE sampled_at NOT IN (date_trunc('hour', now()) - interval '119 minutes', date_trunc('hour', now()) - interval '117 minutes')`);
        await db.pool.query("INSERT INTO item_circulation_history SELECT 'iron_ore', MIN(sampled_at), 7, false FROM item_circulation_samples");
        const day = await history.getItemPriceHistory("iron_ore", "1d");
        expect(day.samples.map(sample => sample.circulation)).toEqual(["7", "7", "7"]);
        expect(day.samples.map(sample => sample.circulationGapBefore)).toEqual([false, true, false]);
        expect(day.samples.map(sample => sample.gapBefore)).toEqual([false, false, false]);
    });
});
