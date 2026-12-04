import type { PoolClient } from "pg";
import { getPool } from "./database.js";
import { getCompanion, rollCompanionTraits, rollRetiredCompanionTraits, type CompanionGender, type CompanionStats } from "./resources/companions.js";

export interface CompanionInstance {
    id: string;
    key: string;
    gender: CompanionGender;
    potential: CompanionStats;
    nickname?: string | null;
}

export type InstanceRow = {
    id: string; key: string; gender: CompanionGender; nickname?: string | null;
    hp: number; dmg: number; def: number; spd: number; crit: number;
};

export function companionInstanceFromRow(row: InstanceRow): CompanionInstance {
    return {
        id: row.id, key: row.key, gender: row.gender, nickname: row.nickname ?? null,
        potential: { HP: row.hp, DMG: row.dmg, DEF: row.def, SPD: row.spd, CRIT: row.crit },
    };
}

export const companionInstanceColumns = "id::text, companion_key AS key, gender, hp, dmg, def, spd, crit, nickname";

function traitsFor(key: string) {
    return getCompanion(key) ? rollCompanionTraits(key) : rollRetiredCompanionTraits();
}

export async function createCompanionInstance(
    client: PoolClient, key: string, location: { playerId: string } | { auctionId: string },
): Promise<CompanionInstance> {
    const traits = traitsFor(key);
    const { HP, DMG, DEF, SPD, CRIT } = traits.potential;
    const row = await client.query<InstanceRow>(
        `INSERT INTO companion_instances (companion_key, player_id, auction_id, gender, hp, dmg, def, spd, crit, is_new)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,TRUE) RETURNING ${companionInstanceColumns}`,
        [key, "playerId" in location ? location.playerId : null, "auctionId" in location ? location.auctionId : null,
            traits.gender, HP, DMG, DEF, SPD, CRIT],
    );
    return companionInstanceFromRow(row.rows[0]);
}

async function migrateCopies(
    client: PoolClient, key: string, quantity: number, location: { playerId: string } | { auctionId: string },
): Promise<CompanionInstance[]> {
    const copies: CompanionInstance[] = [];
    for (let offset = 0; offset < quantity; offset += 500) {
        const traits = Array.from({ length: Math.min(500, quantity - offset) }, () => {
            const rolled = traitsFor(key);
            return { gender: rolled.gender, hp: rolled.potential.HP, dmg: rolled.potential.DMG,
                def: rolled.potential.DEF, spd: rolled.potential.SPD, crit: rolled.potential.CRIT };
        });
        const inserted = await client.query<InstanceRow>(
            `INSERT INTO companion_instances (companion_key,player_id,auction_id,gender,hp,dmg,def,spd,crit)
             SELECT $1,$2,$3,gender,hp,dmg,def,spd,crit
             FROM jsonb_to_recordset($4::jsonb) AS x(gender text,hp smallint,dmg smallint,def smallint,spd smallint,crit smallint)
             RETURNING ${companionInstanceColumns}`,
            [key, "playerId" in location ? location.playerId : null, "auctionId" in location ? location.auctionId : null,
                JSON.stringify(traits)],
        );
        if (inserted.rows.length !== traits.length) throw new Error("Companion migration inserted an unexpected number of copies");
        copies.push(...inserted.rows.slice(0, Math.max(0, 50 - copies.length)).map(companionInstanceFromRow));
    }
    return copies;
}

export async function getCompanionInstances(
    playerId: string, client: Pick<PoolClient, "query"> = getPool(),
): Promise<CompanionInstance[]> {
    const rows = await client.query<InstanceRow>(
        `SELECT ${companionInstanceColumns} FROM companion_instances WHERE player_id=$1 ORDER BY companion_key, id`, [playerId],
    );
    return rows.rows.map(companionInstanceFromRow);
}

export async function getEquippedCompanionInstance(
    client: Pick<PoolClient, "query">, playerId: string, key: string,
): Promise<string | null> {
    const result = await client.query<{ id: string }>(
        `SELECT i.id::text FROM companion_instances i JOIN players p ON p.id=i.player_id
         WHERE i.player_id=$1 AND i.companion_key=$2
         ORDER BY (i.id::text = COALESCE(p.data->'equippedCompanionInstances'->>$2,'')) DESC, i.id LIMIT 1`,
        [playerId, key],
    );
    return result.rows[0]?.id ?? null;
}

export async function getProfileCompanionInstances(playerId: string, includeBase = false) {
    const rows = await getPool().query<InstanceRow & { equipped: boolean; team_slot: number | null; is_new: boolean; in_base: boolean }>(
        `SELECT i.id::text, i.companion_key AS key, i.gender, i.hp, i.dmg, i.def, i.spd, i.crit, i.nickname,
            t.slot AS team_slot, i.is_new, ${includeBase ? "COALESCE(i.base_player_id=$1,FALSE)" : "FALSE"} AS in_base,
            i.player_id=$1 AND (CASE WHEN jsonb_typeof(p.data->'equippedCompanions')='array'
                THEN p.data->'equippedCompanions' ELSE jsonb_build_array(p.data->>'equippedCompanion') END ? i.companion_key)
            AND i.id=(SELECT e.id FROM companion_instances e
                WHERE e.player_id=i.player_id AND e.companion_key=i.companion_key
                ORDER BY (e.id::text=COALESCE(p.data->'equippedCompanionInstances'->>i.companion_key,'')) DESC, e.id LIMIT 1)
            AS equipped
         FROM companion_instances i JOIN players p ON p.id=$1
         LEFT JOIN companion_team_instances t ON t.instance_id=i.id AND t.player_id=i.player_id
         WHERE i.player_id=$1 ${includeBase ? "OR i.base_player_id=$1" : ""} ORDER BY i.companion_key,i.id`, [playerId],
    );
    return rows.rows.map(row => ({
        ...companionInstanceFromRow(row), equipped: Boolean(row.equipped), teamSlot: row.team_slot,
        ...(includeBase ? { isNew: row.is_new, inBase: row.in_base } : {}),
    }));
}

export async function getCompanionCollectionGroups(playerId: string) {
    const result = await getPool().query<{ key: string; quantity: number; baseQuantity: number; newCount: number }>(
        `SELECT companion_key AS key, count(*)::int AS quantity,
            count(*) FILTER (WHERE base_player_id=$1)::int AS "baseQuantity",
            count(*) FILTER (WHERE is_new)::int AS "newCount"
         FROM companion_instances WHERE player_id=$1 OR base_player_id=$1
         GROUP BY companion_key ORDER BY companion_key`, [playerId],
    );
    return result.rows;
}

export async function markCompanionInstancesSeen(playerId: string, ids: readonly string[]): Promise<string[]> {
    const result = await getPool().query<{ id: string }>(
        `UPDATE companion_instances SET is_new=FALSE
         WHERE id=ANY($2::bigint[]) AND (player_id=$1 OR base_player_id=$1) AND is_new RETURNING id::text`,
        [playerId, ids],
    );
    return result.rows.map(row => row.id);
}

export async function renameCompanionInstance(playerId: string, id: string, nickname: string | null): Promise<boolean> {
    const result = await getPool().query(
        "UPDATE companion_instances SET nickname=$3 WHERE id::text=$2 AND player_id=$1 RETURNING id",
        [playerId, id, nickname],
    );
    return result.rowCount === 1;
}

export async function initializeCompanionInstances(): Promise<void> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(1097823945)");
        await client.query(`
            CREATE TABLE IF NOT EXISTS companion_instances (
                id BIGSERIAL PRIMARY KEY,
                companion_key TEXT NOT NULL,
                player_id TEXT REFERENCES players(id),
                auction_id BIGINT REFERENCES auctions(id),
                gender TEXT NOT NULL CHECK (gender IN ('M', 'F')),
                hp SMALLINT NOT NULL CHECK (hp BETWEEN 1 AND 31),
                dmg SMALLINT NOT NULL CHECK (dmg BETWEEN 1 AND 31),
                def SMALLINT NOT NULL CHECK (def BETWEEN 1 AND 31),
                spd SMALLINT NOT NULL CHECK (spd BETWEEN 1 AND 31),
                crit SMALLINT NOT NULL CHECK (crit BETWEEN 1 AND 31),
                CHECK ((player_id IS NOT NULL) <> (auction_id IS NOT NULL))
            );
            CREATE INDEX IF NOT EXISTS companion_instances_owner_idx ON companion_instances (player_id, companion_key, id);
            CREATE INDEX IF NOT EXISTS companion_instances_auction_idx ON companion_instances (auction_id) WHERE auction_id IS NOT NULL;
            CREATE TABLE IF NOT EXISTS companion_team_instances (
                player_id TEXT NOT NULL REFERENCES players(id),
                slot SMALLINT NOT NULL CHECK (slot BETWEEN 1 AND 5),
                instance_id BIGINT NOT NULL UNIQUE REFERENCES companion_instances(id),
                PRIMARY KEY (player_id, slot)
            );
            CREATE TABLE IF NOT EXISTS companion_migrations (name TEXT PRIMARY KEY);
            ALTER TABLE companion_instances ADD COLUMN IF NOT EXISTS nickname TEXT
                CHECK (nickname IS NULL OR char_length(nickname) BETWEEN 1 AND 32);
            ALTER TABLE companion_instances ADD COLUMN IF NOT EXISTS is_new BOOLEAN NOT NULL DEFAULT FALSE;
        `);
        const migrated = await client.query("SELECT 1 FROM companion_migrations WHERE name='individuals-v1'");
        if (!migrated.rowCount) {
            const owned = await client.query<{ player_id: string; companion_key: string; quantity: number }>(
                "SELECT player_id, companion_key, quantity FROM player_companions ORDER BY player_id, companion_key",
            );
            for (const row of owned.rows) {
                await migrateCopies(client, row.companion_key, row.quantity, { playerId: row.player_id });
            }
            const teams = await client.query<{ player_id: string; members: string[] }>(
                "SELECT player_id, members FROM player_companion_teams ORDER BY player_id",
            );
            for (const team of teams.rows) {
                for (const [index, key] of team.members.entries()) {
                    const available = await client.query<{ id: string }>(
                        `SELECT id::text FROM companion_instances i WHERE player_id=$1 AND companion_key=$2
                         AND NOT EXISTS (SELECT 1 FROM companion_team_instances t WHERE t.instance_id=i.id)
                         ORDER BY id LIMIT 1`, [team.player_id, key],
                    );
                    if (!available.rows[0]) throw new Error(`Cannot migrate companion team for ${team.player_id}: missing ${key}`);
                    await client.query(
                        "INSERT INTO companion_team_instances (player_id,slot,instance_id) VALUES ($1,$2,$3)",
                        [team.player_id, index + 1, available.rows[0].id],
                    );
                }
            }
            const escrow = await client.query<{ id: string; key: string; quantity: number; source: "auction" | "claim" }>(`
                SELECT id::text, asset->>'key' AS key, (asset->>'quantity')::integer AS quantity, 'auction' AS source
                FROM auctions WHERE status='active' AND asset->>'kind'='companion'
                UNION ALL
                SELECT auction_id::text, asset->>'key', (asset->>'quantity')::integer, 'claim' AS source
                FROM auction_claims WHERE claimed_at IS NULL AND asset->>'kind'='companion'
            `);
            for (const asset of escrow.rows) {
                if (!asset.key || !Number.isSafeInteger(asset.quantity) || asset.quantity < 1) {
                    throw new Error(`Cannot migrate companion auction ${asset.id}: invalid asset`);
                }
                const copies = await migrateCopies(client, asset.key, asset.quantity, { auctionId: asset.id });
                const table = asset.source === "auction" ? "auctions" : "auction_claims";
                const idColumn = asset.source === "auction" ? "id" : "auction_id";
                await client.query(
                    `UPDATE ${table} SET asset=jsonb_set(asset,'{details}',
                        COALESCE(asset->'details','{}'::jsonb) || jsonb_build_object('companions',$2::jsonb))
                     WHERE ${idColumn}=$1`, [asset.id, JSON.stringify(copies)],
                );
            }
            await client.query("INSERT INTO companion_migrations (name) VALUES ('individuals-v1')");
        }
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}
