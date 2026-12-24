import type { PoolClient } from "pg";
import Player from "../../classes/Player.js";
import { getPool } from "../../core/database.js";
import { companionIdentity, getCompanion } from "../../resources/companions.js";
import { companionImageUrl, companionThumbnailUrl } from "../../resources/companionImages.js";
import { companionInstanceColumns, companionInstanceFromRow, type InstanceRow } from "../companions/companionInstances.js";
import { companionWorth } from "../companions/companionWorth.js";
import { recordAssetAcquisition } from "../players/assetHighlights.js";
import { BotShopError } from "./botShop.js";

export const mallCompanionPageSize = 24;

function priceOf(row: InstanceRow): number {
    return Math.max(1, companionWorth(row.key, row.hp + row.dmg + row.def + row.spd + row.crit));
}

export async function listMallCompanions(page: number, search = "", rarity = "") {
    const pool = getPool();
    const listed = await pool.query<{ key: string }>(
        "SELECT DISTINCT i.companion_key AS key FROM mall_companions m JOIN companion_instances i ON i.id=m.instance_id",
    );
    const text = search.trim().toLowerCase();
    const keys = listed.rows.map(row => row.key).filter(key => {
        const companion = getCompanion(key);
        return companion && companion.name.toLowerCase().includes(text) && (!rarity || companion.rarity === rarity);
    });
    const rows = await pool.query<InstanceRow>(
        `SELECT ${companionInstanceColumns} FROM companion_instances
         JOIN mall_companions m ON m.instance_id=id
         WHERE companion_key=ANY($1::text[]) ORDER BY m.listed_at DESC, companion_instances.id DESC LIMIT $2 OFFSET $3`,
        [keys, mallCompanionPageSize + 1, page * mallCompanionPageSize],
    );
    return {
        available: listed.rows.some(row => getCompanion(row.key)),
        hasMore: rows.rows.length > mallCompanionPageSize,
        companions: rows.rows.slice(0, mallCompanionPageSize).map(row => {
            const companion = getCompanion(row.key)!;
            const { potential } = companionInstanceFromRow(row);
            return {
                id: row.id, key: row.key, baseKey: companionIdentity(row.key)!.baseKey, name: companion.name, rarity: companion.rarity,
                gender: row.gender, potential, totalPotential: Object.values(potential).reduce((sum, value) => sum + value, 0),
                imageUrl: companionImageUrl(row.key, row.gender) ?? null, thumbnailUrl: companionThumbnailUrl(row.key, row.gender) ?? null,
                price: priceOf(row),
            };
        }),
    };
}

async function purchase(client: PoolClient, buyer: string, instanceId: string, expectedPrice: number): Promise<void> {
    const player = await client.query<{ balance: number }>(
        "SELECT COALESCE((data->>'balance')::float8,0) AS balance FROM players WHERE id=$1 FOR UPDATE", [buyer],
    );
    if (!player.rows[0]) throw new BotShopError("Player not found. Play the bot first to create a character.", 404);
    const listing = await client.query<InstanceRow & { owner: string }>(
        `SELECT ${companionInstanceColumns}, player_id AS owner FROM companion_instances
         JOIN mall_companions m ON m.instance_id=id WHERE id::text=$1 FOR UPDATE`, [instanceId],
    );
    const row = listing.rows[0];
    if (!row || !getCompanion(row.key)) throw new BotShopError("This companion is no longer for sale.", 409);
    const price = priceOf(row);
    if (price !== expectedPrice) throw new BotShopError("The companion's price has changed. Refresh and check the new price.", 409);
    if (player.rows[0].balance < price) throw new BotShopError("Not enough balance.", 409);
    await client.query(
        "UPDATE players SET data=jsonb_set(data,'{balance}',to_jsonb((data->>'balance')::numeric-$2::numeric)) WHERE id=$1", [buyer, price],
    );
    await client.query("DELETE FROM mall_companions WHERE instance_id=$1", [row.id]);
    await client.query("UPDATE companion_instances SET player_id=$2, is_new=TRUE WHERE id=$1", [row.id, buyer]);
    const stock = await client.query<{ quantity: number }>(
        "SELECT quantity FROM player_companions WHERE player_id=$1 AND companion_key=$2 FOR UPDATE", [row.owner, row.key],
    );
    if (!stock.rows[0]) throw new Error(`Mall companion records are inconsistent for ${row.key}`);
    await client.query(
        stock.rows[0].quantity === 1
            ? "DELETE FROM player_companions WHERE player_id=$1 AND companion_key=$2"
            : "UPDATE player_companions SET quantity=quantity-1 WHERE player_id=$1 AND companion_key=$2",
        [row.owner, row.key],
    );
    await client.query(
        `INSERT INTO player_companions (player_id,companion_key,quantity) VALUES ($1,$2,1)
         ON CONFLICT (player_id,companion_key) DO UPDATE SET quantity=player_companions.quantity+1`, [buyer, row.key],
    );
    await recordAssetAcquisition(client, "companion", row.key, buyer);
}

export async function buyMallCompanion(buyer: string, instanceId: string, price: number): Promise<void> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await purchase(client, buyer, instanceId, price);
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
    try {
        await Player.invalidate(buyer);
    } catch (error) {
        console.error("Failed to invalidate player cache after a Mall purchase:", error);
    }
}
