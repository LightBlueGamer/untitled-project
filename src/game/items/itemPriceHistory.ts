import { getPool } from "../../core/database.js";
import { getItemCirculation } from "./itemStorage.js";
import { itemPrices } from "./itemPricing.js";
import { ItemCategory, items } from "../../resources/items.js";

const ranges = {
    "1h": { durationMs: 60 * 60_000, bucketSeconds: 60 },
    "1d": { durationMs: 24 * 60 * 60_000, bucketSeconds: 5 * 60 },
    "1w": { durationMs: 7 * 24 * 60 * 60_000, bucketSeconds: 60 * 60 },
    "1m": { durationMs: 30 * 24 * 60 * 60_000, bucketSeconds: 6 * 60 * 60 },
    "1y": { durationMs: 365 * 24 * 60 * 60_000, bucketSeconds: 24 * 60 * 60 },
    "all": { durationMs: null, bucketSeconds: null },
} as const;

export type PriceHistoryRange = keyof typeof ranges;

export function isPriceHistoryRange(value: string): value is PriceHistoryRange {
    return Object.hasOwn(ranges, value);
}

export async function sampleItemPrices(): Promise<void> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const lock = await client.query<{ acquired: boolean }>(
            "SELECT pg_try_advisory_xact_lock(1097823949) AS acquired",
        );
        if (!lock.rows[0].acquired) {
            await client.query("COMMIT");
            return;
        }
        const time = await client.query<{ sampled_at: Date }>("SELECT date_trunc('minute', clock_timestamp()) AS sampled_at");
        const sampledAt = time.rows[0].sampled_at;
        const priceSample = await client.query(
            `INSERT INTO item_price_samples (sampled_at) VALUES ($1) ON CONFLICT DO NOTHING RETURNING sampled_at`, [sampledAt],
        );
        const countSample = await client.query(
            `INSERT INTO item_circulation_samples (sampled_at) VALUES ($1) ON CONFLICT DO NOTHING RETURNING sampled_at`, [sampledAt],
        );
        if (priceSample.rows.length || countSample.rows.length) {
            const circulation = await getItemCirculation(client);
            const prices = itemPrices(circulation);
            const entries = [...prices.entries()];
            if (priceSample.rows.length) {
                await client.query(
                    `INSERT INTO item_price_history (item_key, sampled_at, price)
                     SELECT current.item_key, $3, current.price
                     FROM unnest($1::text[], $2::bigint[]) AS current(item_key, price)
                     LEFT JOIN LATERAL (
                         SELECT price FROM item_price_history
                         WHERE item_key = current.item_key ORDER BY sampled_at DESC LIMIT 1
                     ) previous ON true
                     WHERE previous.price IS DISTINCT FROM current.price`,
                    [entries.map(([key]) => key), entries.map(([, price]) => price), sampledAt],
                );
            }
            if (countSample.rows.length) {
                const keys = entries.map(([key]) => key).filter(key => items[key].category !== ItemCategory.Backpack);
                const quantities = keys.map(key => circulation.get(key) ?? "0");
                await client.query(
                    `INSERT INTO item_circulation_history (item_key, sampled_at, quantity, estimated)
                     SELECT current.item_key, first.sampled_at, current.quantity, true
                     FROM unnest($1::text[], $2::numeric[]) AS current(item_key, quantity)
                     JOIN LATERAL (
                         SELECT sampled_at FROM item_price_history
                         WHERE item_key = current.item_key ORDER BY sampled_at LIMIT 1
                     ) first ON first.sampled_at < $3
                     WHERE NOT EXISTS (SELECT 1 FROM item_circulation_history WHERE item_key = current.item_key)`,
                    [keys, quantities, sampledAt],
                );
                await client.query(
                    `INSERT INTO item_circulation_history (item_key, sampled_at, quantity)
                     SELECT current.item_key, $3, current.quantity
                     FROM unnest($1::text[], $2::numeric[]) AS current(item_key, quantity)
                     LEFT JOIN LATERAL (
                         SELECT quantity, estimated FROM item_circulation_history
                         WHERE item_key = current.item_key ORDER BY sampled_at DESC LIMIT 1
                     ) previous ON true
                     WHERE previous.quantity IS DISTINCT FROM current.quantity OR previous.estimated`,
                    [keys, quantities, sampledAt],
                );
            }
        }
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function getItemPriceHistory(key: string, range: PriceHistoryRange) {
    const pool = getPool();
    const first = await pool.query<{ started_at: Date | null }>(
        "SELECT MIN(sampled_at) AS started_at FROM item_price_history WHERE item_key = $1", [key],
    );
    const startedAt = first.rows[0].started_at;
    if (!startedAt) return { range, startedAt: null, samples: [] };
    const config = ranges[range];
    const now = Date.now();
    const start = config.durationMs === null ? startedAt : new Date(Math.max(startedAt.getTime(), now - config.durationMs));
    const bucketSeconds = config.bucketSeconds ?? Math.max(60, Math.ceil((now - start.getTime()) / 1000 / 240));
    const result = await pool.query<{
        sampled_at: Date; price: string; gap_before: boolean;
        circulation: string | null; circulation_estimated: boolean | null; circulation_gap_before: boolean;
    }>(
        `WITH runs AS (
             SELECT s.sampled_at, LAG(s.sampled_at) OVER (ORDER BY s.sampled_at) AS previous,
                 c.sampled_at IS NOT NULL AS has_count,
                 (SELECT MIN(sampled_at) FROM item_circulation_samples) AS first_count
             FROM item_price_samples s LEFT JOIN item_circulation_samples c USING (sampled_at)
             WHERE s.sampled_at >= $2 AND s.sampled_at <= now()
         ), buckets AS (
             SELECT MIN(sampled_at) AS first_at, MAX(sampled_at) AS sampled_at,
                 BOOL_OR(previous IS NOT NULL AND sampled_at - previous > interval '90 seconds') AS gap_before,
                 BOOL_OR((previous IS NOT NULL AND sampled_at - previous > interval '90 seconds')
                     OR (first_count IS NOT NULL AND sampled_at > first_count AND NOT has_count)) AS circulation_gap_before
             FROM runs GROUP BY FLOOR(EXTRACT(EPOCH FROM sampled_at) / $3::double precision)
         ), first_bucket AS (
             SELECT * FROM buckets ORDER BY first_at LIMIT 1
         ), points AS (
             SELECT sampled_at, gap_before, circulation_gap_before FROM buckets
             UNION ALL
             SELECT first_at, false, false FROM first_bucket WHERE first_at < sampled_at
         )
         SELECT b.sampled_at, b.gap_before, b.circulation_gap_before, h.price::text,
             CASE WHEN c.estimated OR cs.sampled_at IS NOT NULL THEN c.quantity::text END AS circulation,
             CASE WHEN c.estimated OR cs.sampled_at IS NOT NULL THEN c.estimated END AS circulation_estimated
         FROM points b JOIN LATERAL (
             SELECT price FROM item_price_history
             WHERE item_key = $1 AND sampled_at <= b.sampled_at ORDER BY sampled_at DESC LIMIT 1
         ) h ON true
         LEFT JOIN item_circulation_samples cs ON cs.sampled_at = b.sampled_at
         LEFT JOIN LATERAL (
             SELECT quantity, estimated FROM item_circulation_history
             WHERE item_key = $1 AND sampled_at <= b.sampled_at ORDER BY sampled_at DESC LIMIT 1
         ) c ON true ORDER BY b.sampled_at`,
        [key, start, bucketSeconds],
    );
    return {
        range,
        startedAt: startedAt.toISOString(),
        samples: result.rows.map(row => ({
            at: row.sampled_at.toISOString(), price: Number(row.price), gapBefore: row.gap_before,
            circulation: row.circulation, circulationEstimated: row.circulation_estimated,
            circulationGapBefore: row.circulation_gap_before,
        })),
    };
}
