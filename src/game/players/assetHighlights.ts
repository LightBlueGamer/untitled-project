import type { PoolClient } from "pg";
import { getPool } from "../../core/database.js";
import { companionIdentity, companionVariants } from "../../resources/companions.js";
import { backpacks } from "../../resources/items.js";
import { createTimedCache } from "../../core/timedCache.js";
import { ADVISORY_LOCKS } from "../../core/advisoryLocks.js";
import { notDeletedPlayer } from "./deletedPlayers.js";

type AssetKind = "item" | "companion";
type HighlightRow = { id: string; name: string | null; quantity?: string; acquired_at?: Date };

export async function initializeAssetHighlights(): Promise<void> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.assetHighlightsSetup]);
        await client.query(`
            CREATE TABLE IF NOT EXISTS asset_acquisitions (
                kind TEXT NOT NULL CHECK (kind IN ('item', 'companion')),
                asset_key TEXT NOT NULL,
                player_id TEXT NOT NULL,
                acquired_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
                PRIMARY KEY (kind, asset_key, player_id)
            );
            CREATE INDEX IF NOT EXISTS asset_acquisitions_latest_idx
                ON asset_acquisitions (kind, asset_key, acquired_at DESC, player_id);
        `);
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}

export async function initializeAssetHighlightIndexes(): Promise<void> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.assetHighlightsSetup]);
        await client.query(`
            CREATE INDEX IF NOT EXISTS companion_instances_highlights_idx ON companion_instances (companion_key);
            CREATE INDEX IF NOT EXISTS base_items_highlights_idx ON base_items (item_key);
            CREATE INDEX IF NOT EXISTS trade_assets_highlights_idx ON trade_assets (kind, key) WHERE status IN ('offer','claim');
            CREATE INDEX IF NOT EXISTS auctions_highlights_idx ON auctions ((asset->>'kind'), (asset->>'key')) WHERE status='active';
            CREATE INDEX IF NOT EXISTS auction_claims_highlights_idx ON auction_claims ((asset->>'kind'), (asset->>'key')) WHERE claimed_at IS NULL;
        `);
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}

export async function recordAssetAcquisition(client: PoolClient, kind: AssetKind, key: string, playerId: string): Promise<void> {
    const assetKey = kind === "companion"
        ? companionIdentity(key)?.baseKey ?? key.replace(/~(silver|gold|shimmering|rainbow)$/, "")
        : key;
    await client.query(
        `INSERT INTO asset_acquisitions (kind,asset_key,player_id) VALUES ($1,$2,$3)
         ON CONFLICT (kind,asset_key,player_id) DO UPDATE
         SET acquired_at=GREATEST(asset_acquisitions.acquired_at,EXCLUDED.acquired_at)`,
        [kind, assetKey, playerId],
    );
}

export async function getAssetHighlights(kind: AssetKind, key: string) {
    const pool = getPool();
    const identity = kind === "companion" ? companionIdentity(key) : null;
    if (kind === "companion" && !identity) throw new Error(`Unknown companion: ${key}`);
    const baseKey = identity?.baseKey ?? key;
    const keys = identity
        ? [baseKey, ...Object.keys(companionVariants).map(variant => `${baseKey}~${variant}`)]
        : [key];
    const inventory = kind === "companion"
        ? `SELECT COALESCE(player_id,base_player_id) AS player_id, count(*)::bigint AS quantity
           FROM companion_instances WHERE companion_key=ANY($1::text[]) AND (player_id IS NOT NULL OR base_player_id IS NOT NULL)
           GROUP BY COALESCE(player_id,base_player_id)`
        : Object.hasOwn(backpacks, key)
            ? `SELECT p.id AS player_id, 1::bigint AS quantity FROM players p
               LEFT JOIN player_scavenge_state s ON s.player_id=p.id
               WHERE COALESCE(s.backpack_key,'small_pouch')=ANY($1::text[])`
            : `SELECT player_id, quantity::bigint AS quantity FROM player_items WHERE item_key=ANY($1::text[])
               UNION ALL SELECT player_id, quantity::bigint FROM base_items WHERE item_key=ANY($1::text[])`;
    const [recent, top] = await Promise.all([
        pool.query<HighlightRow>(
            `SELECT p.id, p.data->>'name' AS name, a.acquired_at
             FROM asset_acquisitions a JOIN players p ON p.id=a.player_id
             WHERE a.kind=$1 AND a.asset_key=$2 ORDER BY a.acquired_at DESC,a.player_id LIMIT 1`,
            [kind, baseKey],
        ),
        pool.query<HighlightRow>(
            `WITH owned AS (
                ${inventory}
                UNION ALL
                SELECT CASE WHEN status='offer' THEN owner_id ELSE recipient_id END, quantity::bigint
                FROM trade_assets WHERE kind=$2 AND key=ANY($1::text[]) AND status IN ('offer','claim')
                UNION ALL
                SELECT seller_id, (asset->>'quantity')::bigint FROM auctions
                WHERE status='active' AND asset->>'kind'=$2 AND asset->>'key'=ANY($1::text[])
                UNION ALL
                SELECT player_id, (asset->>'quantity')::bigint FROM auction_claims
                WHERE claimed_at IS NULL AND asset->>'kind'=$2 AND asset->>'key'=ANY($1::text[])
             ), totals AS (
                SELECT player_id, sum(quantity) AS quantity FROM owned GROUP BY player_id
             )
             SELECT p.id,p.data->>'name' AS name,t.quantity::text AS quantity
             FROM totals t JOIN players p ON p.id=t.player_id WHERE ${notDeletedPlayer("p.id")}
             ORDER BY t.quantity DESC,p.id ASC LIMIT 1`,
            [keys, kind],
        ),
    ]);
    const recentRow = recent.rows[0];
    const topRow = top.rows[0];
    return {
        recent: recentRow ? { id: recentRow.id, name: recentRow.name || recentRow.id, acquiredAt: recentRow.acquired_at!.toISOString() } : null,
        top: topRow ? { id: topRow.id, name: topRow.name || topRow.id, quantity: topRow.quantity! } : null,
    };
}

const cachedHighlights = createTimedCache<string, Awaited<ReturnType<typeof getAssetHighlights>>>(5_000, 256);

export function getCachedAssetHighlights(kind: AssetKind, key: string) {
    const canonicalKey = kind === "companion" ? companionIdentity(key)?.baseKey ?? key : key;
    return cachedHighlights(`${kind}:${canonicalKey}`, () => getAssetHighlights(kind, key));
}
