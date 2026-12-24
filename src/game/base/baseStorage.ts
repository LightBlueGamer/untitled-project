import type { PoolClient } from "pg";
import Player, { type Data } from "../../classes/Player.js";
import { getPool } from "../../core/database.js";
import { companionInstanceColumns, companionInstanceFromRow, getEquippedCompanionInstance, type InstanceRow } from "../companions/companionInstances.js";
import { getCompanion } from "../../resources/companions.js";
import { companionImageUrl } from "../../resources/companionImages.js";
import { backpacks, items } from "../../resources/items.js";
import { attemptBreeding, processBreeding, readBreeding } from "./baseBreeding.js";
import { harvestFarm, isSeedKey, plantSeed, readFarm } from "./baseFarm.js";
import { createEventNotification } from "../players/notifications.js";
import { ADVISORY_LOCKS } from "../../core/advisoryLocks.js";

export const baseLimits = { items: 50, money: 50_000, companions: 5 } as const;
export const baseBuildings = {
    bank: { name: "Bank", cost: 20_000, minutes: 30, description: "Earn 1% of deposited money every 24 hours." },
    storage: { name: "Storage", cost: 12_000, minutes: 10, description: "+20 item capacity." },
    vault: { name: "Vault", cost: 15_000, minutes: 15, description: "+10,000 money capacity." },
    barn: { name: "Barn", cost: 18_000, minutes: 20, description: "+2 companion capacity." },
    hatchery: { name: "Hatchery", cost: 25_000, minutes: 30, description: "Breed companions with Companion Feed and hold up to two eggs." },
    farm: { name: "Farm", cost: 22_000, minutes: 25, description: "Buy seeds and grow Companion Feed, needed to breed companions." },
} as const;
type BuildingKind = keyof typeof baseBuildings;
type BuildingRow = { slot: number; kind: BuildingKind; ready_at: Date; last_paid_at: Date | null };
export const baseSlots = 3;
const dayMs = 24 * 60 * 60 * 1000;

function isBuildingKind(kind: string): kind is BuildingKind {
    return Object.hasOwn(baseBuildings, kind);
}

export class BaseError extends Error {
    constructor(message: string, public readonly status = 400) { super(message); }
}

export async function initializeBaseStorage(): Promise<void> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.baseSetup]);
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
            ALTER TABLE player_bases DROP CONSTRAINT IF EXISTS player_bases_money_check;
            ALTER TABLE player_bases ADD CONSTRAINT player_bases_money_check CHECK (money BETWEEN 0 AND 60000);
            CREATE TABLE IF NOT EXISTS base_buildings (
                player_id TEXT NOT NULL REFERENCES players(id),
                slot SMALLINT NOT NULL,
                kind TEXT NOT NULL,
                ready_at TIMESTAMPTZ NOT NULL,
                last_paid_at TIMESTAMPTZ,
                PRIMARY KEY (player_id, slot),
                UNIQUE (player_id, kind)
            );
            ALTER TABLE base_buildings DROP CONSTRAINT IF EXISTS base_buildings_slot_check;
            ALTER TABLE base_buildings ADD CONSTRAINT base_buildings_slot_check CHECK (slot BETWEEN 1 AND ${baseSlots});
            ALTER TABLE base_buildings DROP CONSTRAINT IF EXISTS base_buildings_kind_check;
            ALTER TABLE base_buildings ADD CONSTRAINT base_buildings_kind_check
                CHECK (kind IN ('bank', 'storage', 'vault', 'barn', 'hatchery', 'farm'));
            ALTER TABLE player_bases ADD COLUMN IF NOT EXISTS feed INTEGER NOT NULL DEFAULT 0 CHECK (feed >= 0);
            CREATE TABLE IF NOT EXISTS base_farm_fields (
                player_id TEXT NOT NULL REFERENCES players(id),
                field SMALLINT NOT NULL CHECK (field BETWEEN 1 AND 4),
                seed TEXT NOT NULL,
                ready_at TIMESTAMPTZ NOT NULL,
                PRIMARY KEY (player_id, field)
            );
            CREATE TABLE IF NOT EXISTS base_breeding_pairs (
                player_id TEXT PRIMARY KEY REFERENCES players(id),
                male_id BIGINT NOT NULL REFERENCES companion_instances(id),
                female_id BIGINT NOT NULL REFERENCES companion_instances(id),
                next_egg_at TIMESTAMPTZ,
                processed_at TIMESTAMPTZ NOT NULL,
                CHECK (male_id <> female_id)
            );
            CREATE TABLE IF NOT EXISTS base_eggs (
                id BIGSERIAL PRIMARY KEY,
                player_id TEXT NOT NULL REFERENCES players(id),
                companion_key TEXT NOT NULL,
                gender TEXT NOT NULL CHECK (gender IN ('M','F')),
                hp SMALLINT NOT NULL CHECK (hp BETWEEN 1 AND 31),
                dmg SMALLINT NOT NULL CHECK (dmg BETWEEN 1 AND 31),
                def SMALLINT NOT NULL CHECK (def BETWEEN 1 AND 31),
                spd SMALLINT NOT NULL CHECK (spd BETWEEN 1 AND 31),
                crit SMALLINT NOT NULL CHECK (crit BETWEEN 1 AND 31),
                ready_at TIMESTAMPTZ NOT NULL
            );
            ALTER TABLE base_eggs ADD COLUMN IF NOT EXISTS father_id BIGINT;
            ALTER TABLE base_eggs ADD COLUMN IF NOT EXISTS mother_id BIGINT;
            CREATE INDEX IF NOT EXISTS base_eggs_player_idx ON base_eggs(player_id);
            CREATE INDEX IF NOT EXISTS base_eggs_mother_idx ON base_eggs(mother_id) WHERE mother_id IS NOT NULL;
            DELETE FROM base_breeding_pairs;
        `);
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}

function buildingLimits(buildings: BuildingRow[], time: number) {
    const active = (kind: BuildingKind) => buildings.some(building => building.kind === kind && building.ready_at.getTime() <= time);
    return {
        items: baseLimits.items + (active("storage") ? 20 : 0),
        money: baseLimits.money + (active("vault") ? 10_000 : 0),
        companions: baseLimits.companions + (active("barn") ? 2 : 0),
    };
}

async function loadBaseState(client: PoolClient, user: string) {
    await client.query("INSERT INTO player_bases (player_id) VALUES ($1) ON CONFLICT DO NOTHING", [user]);
    const balance = await client.query<{ money: number; now: Date }>(
        "SELECT money, clock_timestamp() AS now FROM player_bases WHERE player_id=$1", [user],
    );
    const buildings = (await client.query<BuildingRow>(
        "SELECT slot, kind, ready_at, last_paid_at FROM base_buildings WHERE player_id=$1 ORDER BY slot", [user],
    )).rows;
    const now = balance.rows[0].now.getTime();
    let money = balance.rows[0].money;
    const bank = buildings.find(building => building.kind === "bank");
    if (bank) {
        const lastPaid = (bank.last_paid_at ?? bank.ready_at).getTime();
        const days = Math.max(0, Math.floor((now - lastPaid) / dayMs));
        if (days) {
            const previousMoney = money;
            const preference = await client.query<{ enabled_at: Date }>(
                "SELECT enabled_at FROM notification_preferences WHERE user_id=$1 AND type='bank_income' AND mode<>'off'", [user],
            );
            const enabledAt = preference.rows[0]?.enabled_at.getTime() ?? Infinity;
            let notifiableIncome = 0;
            let day = 1;
            while (day <= days) {
                const payoutTime = lastPaid + day * dayMs;
                const capacity = buildingLimits(buildings, payoutTime).money;
                const income = Math.floor(money / 100);
                if (!income) break;
                if (money >= capacity) {
                    const vault = buildings.find(building => building.kind === "vault" && building.ready_at.getTime() > payoutTime);
                    if (!vault) break;
                    day = Math.max(day + 1, Math.ceil((vault.ready_at.getTime() - lastPaid) / dayMs));
                    continue;
                }
                const nextMoney = Math.min(capacity, money + income);
                if (payoutTime >= enabledAt) notifiableIncome += nextMoney - money;
                money = nextMoney;
                day++;
            }
            await client.query("UPDATE player_bases SET money=$2 WHERE player_id=$1", [user, money]);
            await client.query("UPDATE base_buildings SET last_paid_at=$2 WHERE player_id=$1 AND slot=$3",
                [user, new Date(lastPaid + days * dayMs), bank.slot]);
            if (notifiableIncome > 0) {
                const totalIncome = money - previousMoney;
                const message = notifiableIncome === totalIncome
                    ? `Your bank generated $${notifiableIncome} in income.`
                    : `Your bank generated $${notifiableIncome} since notifications were enabled; $${totalIncome} was credited in total.`;
                await createEventNotification(client, user, "bank_income", "Bank income", message, "/profile?tab=base");
            }
        }
    }
    return { money, now, buildings, limits: buildingLimits(buildings, now) };
}

async function lockPlayer(client: PoolClient, user: string): Promise<Partial<Data>> {
    const row = await client.query<{ data: Partial<Data> }>("SELECT data FROM players WHERE id=$1 FOR UPDATE", [user]);
    if (!row.rows[0]) throw new BaseError("Player not found. Start playing on Discord first.", 404);
    return row.rows[0].data;
}

export async function settleBankBeforeEnabling(client: PoolClient, user: string): Promise<void> {
    const player = await client.query(`SELECT p.id FROM players p WHERE p.id=$1
        AND EXISTS (SELECT 1 FROM base_buildings b WHERE b.player_id=p.id AND b.kind='bank')
        FOR UPDATE OF p`, [user]);
    if (player.rowCount) await loadBaseState(client, user);
}

export async function tickBaseIncome(): Promise<void> {
    for (let i = 0; i < 100; i++) {
        const client = await getPool().connect();
        try {
            await client.query("BEGIN");
            const result = await client.query<{ id: string }>(`
                SELECT p.id FROM players p
                JOIN notification_preferences pref ON pref.user_id=p.id AND pref.type='bank_income' AND pref.mode<>'off'
                JOIN base_buildings b ON b.player_id=p.id AND b.kind='bank'
                WHERE COALESCE(b.last_paid_at,b.ready_at)+interval '24 hours'<=clock_timestamp()
                ORDER BY p.id FOR UPDATE OF p SKIP LOCKED LIMIT 1
            `);
            if (!result.rows.length) {
                await client.query("COMMIT");
                return;
            }
            await loadBaseState(client, result.rows[0].id);
            await client.query("COMMIT");
        } catch (error) {
            await client.query("ROLLBACK");
            throw error;
        } finally { client.release(); }
    }
}

export async function getBase(user: string) {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const data = await lockPlayer(client, user);
        const state = await loadBaseState(client, user);
        await processBreeding(client, user, state.now);
        const breeding = await readBreeding(client, user);
        const farm = await readFarm(client, user, state.now);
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
            breedReadyAt: row.breed_ready_at?.toISOString() ?? null,
            pregnant: breeding.pregnantIds.includes(row.id),
            imageUrl: (row.gender === "F" && breeding.pregnantIds.includes(row.id)
                ? companionImageUrl(row.key, "F", true) : undefined) ?? companionImageUrl(row.key, row.gender),
        }));
        return {
            limits: state.limits,
            serverNow: new Date(state.now).toISOString(),
            buildingOptions: baseBuildings,
            farm,
            breeding: {
                ...breeding,
                hatchItems: ownedItems.rows.filter(row => items[row.key]?.hatchMinutes).map(row => ({
                    key: row.key, name: items[row.key].name, quantity: row.quantity, minutes: items[row.key].hatchMinutes,
                })),
            },
            buildings: state.buildings.map(building => ({
                slot: building.slot, kind: building.kind, readyAt: building.ready_at.toISOString(),
                complete: building.ready_at.getTime() <= state.now,
            })),
            player: { money: data.balance ?? 0, items: describeItems(ownedItems.rows), companions: describeCompanions(ownedCompanions.rows) },
            base: { money: state.money, items: describeItems(storedItems.rows), companions: describeCompanions(storedCompanions.rows) },
        };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}

export async function changeBaseBuilding(user: string, action: "build" | "demolish", slot: number, kind: string): Promise<void> {
    if ((action !== "build" && action !== "demolish") || !Number.isInteger(slot) || slot < 1 || slot > baseSlots
        || !isBuildingKind(kind)) throw new BaseError("Invalid building request.");
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await lockPlayer(client, user);
        const state = await loadBaseState(client, user);
        await processBreeding(client, user, state.now);
        const current = state.buildings.find(building => building.slot === slot);
        if (action === "build") {
            if (current) throw new BaseError("That building slot is occupied.", 409);
            if (state.buildings.some(building => building.kind === kind)) throw new BaseError("You already have that building.", 409);
            const building = baseBuildings[kind];
            if (state.money < building.cost) throw new BaseError("Not enough money in your base vault.", 409);
            const ready = new Date(state.now + building.minutes * 60_000);
            await client.query("UPDATE player_bases SET money=money-$2 WHERE player_id=$1", [user, building.cost]);
            await client.query(
                "INSERT INTO base_buildings (player_id,slot,kind,ready_at,last_paid_at) VALUES ($1,$2,$3,$4,$5)",
                [user, slot, kind, ready, kind === "bank" ? ready : null],
            );
        } else {
            if (!current || current.kind !== kind) throw new BaseError("That building slot has changed. Refresh your base.", 409);
            if (kind === "hatchery") {
                const breeding = await readBreeding(client, user);
                if (breeding.eggs.length) throw new BaseError("Let all eggs hatch before removing the hatchery.", 409);
            }
            if (kind === "farm") {
                const planted = await client.query("SELECT 1 FROM base_farm_fields WHERE player_id=$1", [user]);
                if (planted.rowCount) throw new BaseError("Harvest or finish all crops before removing the farm.", 409);
            }
            const limits = buildingLimits(state.buildings.filter(building => building.slot !== slot), state.now);
            const used = await client.query<{ items: string; companions: number }>(
                `SELECT (SELECT COALESCE(SUM(quantity),0)::text FROM base_items WHERE player_id=$1) AS items,
                        (SELECT count(*)::int FROM companion_instances WHERE base_player_id=$1) AS companions`, [user],
            );
            if (state.money > limits.money || Number(used.rows[0].items) > limits.items || used.rows[0].companions > limits.companions) {
                throw new BaseError("Withdraw stored assets before removing this building; the remaining base capacity is too small.", 409);
            }
            await client.query("DELETE FROM base_buildings WHERE player_id=$1 AND slot=$2", [user, slot]);
        }
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}

export async function breedBaseCompanions(user: string, maleId: string, femaleId: string): Promise<{ success: boolean }> {
    if (!/^[1-9]\d*$/.test(maleId) || !/^[1-9]\d*$/.test(femaleId) || maleId === femaleId) {
        throw new BaseError("Select two different companions.");
    }
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await lockPlayer(client, user);
        const state = await loadBaseState(client, user);
        await processBreeding(client, user, state.now);
        if (!state.buildings.some(building => building.kind === "hatchery" && building.ready_at.getTime() <= state.now)) {
            throw new BaseError("Build a hatchery before breeding.", 409);
        }
        const result = await attemptBreeding(client, user, maleId, femaleId, state.now);
        if ("error" in result) throw new BaseError(result.error, 409);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}

export async function changeBaseFarm(user: string, action: "plant" | "harvest", seed?: string): Promise<{ feed?: number }> {
    if ((action !== "plant" && action !== "harvest") || (action === "plant" && !isSeedKey(seed))) throw new BaseError("Invalid farm request.");
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await lockPlayer(client, user);
        const state = await loadBaseState(client, user);
        if (!state.buildings.some(building => building.kind === "farm" && building.ready_at.getTime() <= state.now)) {
            throw new BaseError("Build a farm first.", 409);
        }
        let feed: number | undefined;
        if (action === "plant" && isSeedKey(seed)) {
            const error = await plantSeed(client, user, seed, state.money, state.now);
            if (error) throw new BaseError(error, 409);
        } else {
            const harvested = await harvestFarm(client, user, state.now);
            if (harvested === null) throw new BaseError("Nothing is ready to harvest yet.", 409);
            feed = harvested;
        }
        await client.query("COMMIT");
        return { feed };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}

export async function accelerateBaseEgg(user: string, eggId: string, itemKey: string): Promise<void> {
    const item = Object.hasOwn(items, itemKey) ? items[itemKey] : undefined;
    if (!/^[1-9]\d*$/.test(eggId) || !item?.hatchMinutes) throw new BaseError("Choose an egg and a Hatch Crystal.");
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await lockPlayer(client, user);
        const state = await loadBaseState(client, user);
        await processBreeding(client, user, state.now);
        const egg = (await client.query<{ ready_at: Date }>(
            "SELECT ready_at FROM base_eggs WHERE id::text=$1 AND player_id=$2", [eggId, user],
        )).rows[0];
        if (!egg) throw new BaseError("That egg is no longer in your Hatchery. Refresh your base.", 409);
        if (egg.ready_at.getTime() <= state.now) throw new BaseError("That egg is already ready; it needs companion space, not a Hatch Crystal.", 409);
        const inventory = (await client.query<{ quantity: number }>(
            "SELECT quantity FROM player_items WHERE player_id=$1 AND item_key=$2 FOR UPDATE", [user, itemKey],
        )).rows[0];
        if (!inventory) throw new BaseError("You do not have that Hatch Crystal in your inventory.", 409);
        if (inventory.quantity === 1) {
            await client.query("DELETE FROM player_items WHERE player_id=$1 AND item_key=$2", [user, itemKey]);
        } else {
            await client.query("UPDATE player_items SET quantity=quantity-1 WHERE player_id=$1 AND item_key=$2", [user, itemKey]);
        }
        await client.query("UPDATE base_eggs SET ready_at=$3 WHERE id::text=$1 AND player_id=$2",
            [eggId, user, new Date(Math.max(state.now, egg.ready_at.getTime() - item.hatchMinutes * 60_000))]);
        await processBreeding(client, user, state.now);
        await client.query("COMMIT");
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
        const state = await loadBaseState(client, user);
        await processBreeding(client, user, state.now);
        const deposit = direction === "deposit";
        if (kind === "money") {
            const baseMoney = state.money;
            if (deposit && baseMoney + quantity > state.limits.money) throw new BaseError("Base money capacity exceeded.", 409);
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
            let capacity: number = state.limits.items;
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
            if (deposit && row.rows[0].quantity === quantity) {
                await client.query("UPDATE player_scavenge_state SET equipped_tools=array_remove(equipped_tools,$2) WHERE player_id=$1", [user, key]);
            }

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
                if (count.rows[0].count >= state.limits.companions) throw new BaseError("Base companion capacity is full.", 409);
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
                await processBreeding(client, user, state.now);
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

export async function tickBaseBreeding(): Promise<void> {
    for (let i = 0; i < 100; i++) {
        const client = await getPool().connect();
        try {
            await client.query("BEGIN");
            const result = await client.query<{ id: string }>(
                `SELECT p.id FROM players p WHERE
                    EXISTS (SELECT 1 FROM base_eggs e WHERE e.player_id=p.id AND e.ready_at<=clock_timestamp())
                        AND (SELECT count(*) FROM companion_instances c WHERE c.base_player_id=p.id)
                            < 5 + CASE WHEN EXISTS (SELECT 1 FROM base_buildings b WHERE b.player_id=p.id
                                AND b.kind='barn' AND b.ready_at<=clock_timestamp()) THEN 2 ELSE 0 END
                 ORDER BY p.id FOR UPDATE OF p SKIP LOCKED LIMIT 1`,
            );
            if (!result.rows.length) {
                await client.query("COMMIT");
                return;
            }
            const user = result.rows[0].id;
            const state = await loadBaseState(client, user);
            await processBreeding(client, user, state.now);
            await client.query("COMMIT");
        } catch (error) {
            await client.query("ROLLBACK");
            throw error;
        } finally { client.release(); }
    }
}
