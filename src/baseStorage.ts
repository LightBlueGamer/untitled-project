import type { PoolClient } from "pg";
import Player, { type Data } from "./classes/Player.js";
import { getPool } from "./database.js";
import { companionInstanceColumns, companionInstanceFromRow, getEquippedCompanionInstance, type InstanceRow } from "./companionInstances.js";
import { getCompanion } from "./resources/companions.js";
import { backpacks, items } from "./resources/items.js";

export const baseLimits = { items: 50, money: 50_000, companions: 5 } as const;

export class BaseError extends Error {
    constructor(message: string, public readonly status = 400) { super(message); }
}

export async function initializeBaseStorage(): Promise<void> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(1097823947)");
        await client.query(`
            CREATE TABLE IF NOT EXISTS player_bases (
                player_id TEXT PRIMARY KEY REFERENCES players(id),
                money INTEGER NOT NULL DEFAULT 0 CHECK (money BETWEEN 0 AND 50000)
            );
            CREATE TABLE IF NOT EXISTS base_items (
                player_id TEXT NOT NULL REFERENCES players(id),
                item_key TEXT NOT NULL,
                quantity INTEGER NOT NULL CHECK (quantity > 0),
                PRIMARY KEY (player_id, item_key)
            );
        `);
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}

async function lockPlayer(client: PoolClient, user: string): Promise<Partial<Data>> {
    const row = await client.query<{ data: Partial<Data> }>("SELECT data FROM players WHERE id=$1 FOR UPDATE", [user]);
    if (!row.rows[0]) throw new BaseError("Player not found. Start playing on Discord first.", 404);
    return row.rows[0].data;
}

export async function getBase(user: string) {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const data = await lockPlayer(client, user);
        const balance = await client.query<{ money: number }>("SELECT money FROM player_bases WHERE player_id=$1", [user]);
        const ownedItems = await client.query<{ key: string; quantity: number }>("SELECT item_key AS key,quantity FROM player_items WHERE player_id=$1 ORDER BY item_key", [user]);
        const storedItems = await client.query<{ key: string; quantity: number }>("SELECT item_key AS key,quantity FROM base_items WHERE player_id=$1 ORDER BY item_key", [user]);
        const ownedCompanions = await client.query<InstanceRow>(`SELECT ${companionInstanceColumns} FROM companion_instances WHERE player_id=$1 ORDER BY companion_key,id`, [user]);
        const storedCompanions = await client.query<InstanceRow>(`SELECT ${companionInstanceColumns} FROM companion_instances WHERE base_player_id=$1 ORDER BY companion_key,id`, [user]);
        await client.query("COMMIT");
        const describeItems = (rows: { key: string; quantity: number }[]) => rows.map(row => ({
            ...row, name: items[row.key]?.name ?? row.key,
        }));
        const describeCompanions = (rows: InstanceRow[]) => rows.map(row => ({
            ...companionInstanceFromRow(row), name: row.nickname ?? getCompanion(row.key)?.name ?? row.key,
        }));
        return {
            limits: baseLimits,
            player: { money: data.balance ?? 0, items: describeItems(ownedItems.rows), companions: describeCompanions(ownedCompanions.rows) },
            base: { money: balance.rows[0]?.money ?? 0, items: describeItems(storedItems.rows), companions: describeCompanions(storedCompanions.rows) },
        };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}

type Transfer = { direction: "deposit" | "withdraw"; kind: "item" | "money" | "companion"; key: string; quantity: number };

export async function transferBase(user: string, input: Transfer): Promise<void> {
    const { direction, kind, key, quantity } = input;
    if (!["deposit", "withdraw"].includes(direction) || !["item", "money", "companion"].includes(kind)
        || typeof key !== "string" || key.length > 100 || !Number.isSafeInteger(quantity) || quantity < 1
        || quantity > Number.MAX_SAFE_INTEGER || (kind === "companion" && (quantity !== 1 || !/^[1-9]\d*$/.test(key)))) {
        throw new BaseError("Invalid transfer.");
    }
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const data = await lockPlayer(client, user);
        await client.query("INSERT INTO player_bases (player_id) VALUES ($1) ON CONFLICT DO NOTHING", [user]);
        const deposit = direction === "deposit";
        if (kind === "money") {
            const result = await client.query<{ money: number }>("SELECT money FROM player_bases WHERE player_id=$1", [user]);
            const baseMoney = result.rows[0].money;
            if (deposit && baseMoney + quantity > baseLimits.money) throw new BaseError("Base money capacity exceeded.", 409);
            if (!deposit && baseMoney < quantity) throw new BaseError("Insufficient base funds.", 409);
            const wallet = await client.query(`UPDATE players SET data=jsonb_set(data,'{balance}',
                to_jsonb(COALESCE((data->>'balance')::numeric,0)+$2::numeric))
                WHERE id=$1 AND COALESCE((data->>'balance')::numeric,0)+$2::numeric BETWEEN 0 AND 9007199254740991 RETURNING id`,
            [user, deposit ? -quantity : quantity]);
            if (!wallet.rowCount) throw new BaseError("Insufficient wallet funds or wallet capacity.", 409);
            await client.query("UPDATE player_bases SET money=$2 WHERE player_id=$1", [user, baseMoney + (deposit ? quantity : -quantity)]);
        } else if (kind === "item") {
            const source = deposit ? "player_items" : "base_items";
            const destination = deposit ? "base_items" : "player_items";
            const row = await client.query<{ quantity: number }>(`SELECT quantity FROM ${source} WHERE player_id=$1 AND item_key=$2 FOR UPDATE`, [user, key]);
            if (!row.rows[0] || row.rows[0].quantity < quantity) throw new BaseError("Not enough items available.", 409);
            const used = await client.query<{ used: string }>(`SELECT COALESCE(SUM(quantity),0)::text AS used FROM ${destination} WHERE player_id=$1`, [user]);
            let capacity: number = baseLimits.items;
            if (!deposit) {
                const state = await client.query<{ backpack_key: string }>("SELECT backpack_key FROM player_scavenge_state WHERE player_id=$1", [user]);
                const backpack = backpacks[state.rows[0]?.backpack_key ?? "small_pouch"];
                if (!backpack) throw new Error("Unknown equipped backpack");
                capacity = backpack.capacity;
            }
            if (Number(used.rows[0].used) + quantity > capacity) throw new BaseError(deposit ? "Not enough base item space." : "Not enough backpack space.", 409);
            if (row.rows[0].quantity === quantity) await client.query(`DELETE FROM ${source} WHERE player_id=$1 AND item_key=$2`, [user, key]);
            else await client.query(`UPDATE ${source} SET quantity=quantity-$3 WHERE player_id=$1 AND item_key=$2`, [user, key, quantity]);
            await client.query(`INSERT INTO ${destination} (player_id,item_key,quantity) VALUES ($1,$2,$3)
                ON CONFLICT (player_id,item_key) DO UPDATE SET quantity=${destination}.quantity+EXCLUDED.quantity`, [user, key, quantity]);
            if (deposit) await client.query("UPDATE player_scavenge_state SET equipped_tools=array_remove(equipped_tools,$2) WHERE player_id=$1", [user, key]);
        } else {
            const owner = deposit ? "player_id" : "base_player_id";
            const row = await client.query<InstanceRow>(`SELECT ${companionInstanceColumns} FROM companion_instances WHERE ${owner}=$1 AND id::text=$2 FOR UPDATE`, [user, key]);
            const copy = row.rows[0];
            if (!copy) throw new BaseError("Companion not found.", 409);
            if (deposit) {
                const battle = await client.query(`SELECT 1 FROM companion_duels WHERE status='active' AND (player_one=$1 OR player_two=$1)
                    UNION ALL SELECT 1 FROM companion_battles WHERE player_id=$1 AND state->>'result' IS NULL LIMIT 1`, [user]);
                if (battle.rowCount) throw new BaseError("Finish or forfeit your current battle before storing companions.", 409);
                const count = await client.query<{ count: number }>("SELECT count(*)::int AS count FROM companion_instances WHERE base_player_id=$1", [user]);
                if (count.rows[0].count >= baseLimits.companions) throw new BaseError("Base companion capacity is full.", 409);
                const team = await client.query<{ id: string; key: string }>(`SELECT i.id::text,i.companion_key AS key FROM companion_team_instances t
                    JOIN companion_instances i ON i.id=t.instance_id WHERE t.player_id=$1 ORDER BY t.slot`, [user]);
                if (team.rows.some(member => member.id === key)) {
                    const remaining = team.rows.filter(member => member.id !== key);
                    await client.query("DELETE FROM companion_team_instances WHERE player_id=$1", [user]);
                    await client.query("UPDATE player_companion_teams SET members=$2 WHERE player_id=$1", [user, remaining.map(member => member.key)]);
                    for (const [index, member] of remaining.entries()) {
                        await client.query("INSERT INTO companion_team_instances (player_id,slot,instance_id) VALUES ($1,$2,$3)", [user, index + 1, member.id]);
                    }
                }
                const player = new Player(user, user, data);
                if (player.equippedCompanions.includes(copy.key) && await getEquippedCompanionInstance(client, user, copy.key) === key) {
                    const equipment = player.equippedCompanions.filter(entry => entry !== copy.key);
                    await client.query(`UPDATE players SET data=jsonb_set(jsonb_set(
                        jsonb_set(data,'{equippedCompanions}',$2::jsonb),'{equippedCompanion}',COALESCE($2::jsonb->0,'null'::jsonb)),
                        '{equippedCompanionInstances}',COALESCE(data->'equippedCompanionInstances','{}'::jsonb)-$3::text) WHERE id=$1`,
                    [user, JSON.stringify(equipment), copy.key]);
                }
                const owned = await client.query<{ quantity: number }>("SELECT quantity FROM player_companions WHERE player_id=$1 AND companion_key=$2 FOR UPDATE", [user, copy.key]);
                if (!owned.rows[0]) throw new Error("Companion inventory records are inconsistent");
                if (owned.rows[0].quantity === 1) await client.query("DELETE FROM player_companions WHERE player_id=$1 AND companion_key=$2", [user, copy.key]);
                else await client.query("UPDATE player_companions SET quantity=quantity-1 WHERE player_id=$1 AND companion_key=$2", [user, copy.key]);
                await client.query("UPDATE companion_instances SET player_id=NULL,base_player_id=$1 WHERE id::text=$2", [user, key]);
            } else {
                await client.query(`INSERT INTO player_companions (player_id,companion_key,quantity) VALUES ($1,$2,1)
                    ON CONFLICT (player_id,companion_key) DO UPDATE SET quantity=player_companions.quantity+1`, [user, copy.key]);
                await client.query("UPDATE companion_instances SET player_id=$1,base_player_id=NULL WHERE id::text=$2", [user, key]);
            }
        }
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
    try { await Player.invalidate(user); }
    catch (error) { console.error("Failed to invalidate player cache after base transfer:", error); }
}
