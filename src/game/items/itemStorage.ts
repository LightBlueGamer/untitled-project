import { getPool } from "../../core/database.js";
import Player, { type Data, type ExperienceResult } from "../../classes/Player.js";
import { Backpack, BackpackUpgrade, backpacks, CraftableItem, describeConsumableBonus, describeExperienceConsumable, describeToolBonus, getScavengeWeight, items, ItemCategory, Tool, tools, type ConsumableBonus, type Item } from "../../resources/items.js";
import { Rarity, raritySelectionWeights } from "../../resources/rarities.js";
import type { PoolClient } from "pg";
import { getRecipePinState, lockRecipePinState, pinnedIngredientKeys, recipeIngredients } from "./recipePins.js";
import { getVoteMultiplier } from "../players/voteStorage.js";
import { itemPrices } from "./itemPricing.js";
import { recordAssetAcquisition } from "../players/assetHighlights.js";
import { repeatableMultiplier, SkillEffect } from "../../resources/skills.js";
import { ADVISORY_LOCKS } from "../../core/advisoryLocks.js";

export const scavengeCooldownMs = 5 * 60 * 1000;
const backpackKeys = Object.entries(items).filter(([, item]) => item.category === ItemCategory.Backpack).map(([key]) => key);

export function getScavengeCooldownMs(player: Player): number {
    const repeatable = repeatableMultiplier(player.skills, SkillEffect.ScavengeCooldown);
    return Math.max(1, Math.floor(Math.max(60_000 * repeatable, scavengeCooldownMs * player.scavengeCooldownMultiplier)));
}

export interface OwnedItem {
    key: string;
    quantity: number;
}

export interface ActiveItemBonus {
    type: string;
    multiplier: number;
    expiresAt: string;
}

export interface ScavengeState {
    equippedTools: string[];
    nextScavengeAt: string | null;
    backpackKey: string;
}

export async function initializeItemStorage(): Promise<void> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.itemStorageSetup]);
        await client.query(`
            CREATE TABLE IF NOT EXISTS player_items (
                player_id TEXT NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
                item_key TEXT NOT NULL,
                quantity INTEGER NOT NULL CHECK (quantity > 0),
                PRIMARY KEY (player_id, item_key)
            );
            CREATE TABLE IF NOT EXISTS bot_shop_resale_stock (
                item_key TEXT PRIMARY KEY,
                quantity BIGINT NOT NULL CHECK (quantity >= 0 AND quantity <= 9007199254740991)
            );
            CREATE TABLE IF NOT EXISTS bot_shop_resale_contributions (
                player_id TEXT NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
                item_key TEXT NOT NULL,
                quantity BIGINT NOT NULL CHECK (quantity > 0),
                PRIMARY KEY (player_id, item_key)
            );
            CREATE TABLE IF NOT EXISTS bot_shop_resale_contribution_migrations (
                migration TEXT PRIMARY KEY
            );
            CREATE INDEX IF NOT EXISTS bot_shop_resale_contributions_item_idx
                ON bot_shop_resale_contributions (item_key);
            CREATE TABLE IF NOT EXISTS player_scavenge_state (
                player_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE RESTRICT,
                equipped_tools TEXT[] NOT NULL DEFAULT '{}',
                backpack_key TEXT NOT NULL DEFAULT 'small_pouch',
                next_scavenge_at TIMESTAMPTZ
            );
            ALTER TABLE player_scavenge_state ADD COLUMN IF NOT EXISTS backpack_key TEXT NOT NULL DEFAULT 'small_pouch';
            ALTER TABLE player_scavenge_state ADD COLUMN IF NOT EXISTS auto_sell BOOLEAN NOT NULL DEFAULT false;
            ALTER TABLE player_scavenge_state ADD COLUMN IF NOT EXISTS auto_sell_prestige INTEGER;
            CREATE TABLE IF NOT EXISTS player_item_bonuses (
                player_id TEXT NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
                bonus_type TEXT NOT NULL,
                multiplier DOUBLE PRECISION NOT NULL CHECK (multiplier > 0),
                expires_at TIMESTAMPTZ NOT NULL,
                PRIMARY KEY (player_id, bonus_type)
            );
            CREATE TABLE IF NOT EXISTS player_recipe_pins (
                player_id TEXT PRIMARY KEY,
                pinned_recipes TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(pinned_recipes) <= 3),
                protect_items BOOLEAN NOT NULL DEFAULT false
            );
            CREATE TABLE IF NOT EXISTS player_sale_protections (
                player_id TEXT PRIMARY KEY,
                protected_items TEXT[] NOT NULL DEFAULT '{}',
                protected_categories TEXT[] NOT NULL DEFAULT '{}',
                protected_rarities TEXT[] NOT NULL DEFAULT '{}'
            );
            CREATE TABLE IF NOT EXISTS item_price_samples (
                sampled_at TIMESTAMPTZ PRIMARY KEY
            );
            CREATE TABLE IF NOT EXISTS item_price_history (
                item_key TEXT NOT NULL,
                sampled_at TIMESTAMPTZ NOT NULL REFERENCES item_price_samples(sampled_at),
                price BIGINT NOT NULL CHECK (price >= 0 AND price <= 9007199254740991),
                PRIMARY KEY (item_key, sampled_at)
            );
            CREATE TABLE IF NOT EXISTS item_circulation_samples (
                sampled_at TIMESTAMPTZ PRIMARY KEY REFERENCES item_price_samples(sampled_at)
            );
            CREATE TABLE IF NOT EXISTS item_circulation_history (
                item_key TEXT NOT NULL,
                sampled_at TIMESTAMPTZ NOT NULL REFERENCES item_price_samples(sampled_at),
                quantity NUMERIC NOT NULL CHECK (quantity >= 0 AND quantity = trunc(quantity)),
                estimated BOOLEAN NOT NULL DEFAULT false,
                PRIMARY KEY (item_key, sampled_at)
            );
            CREATE TABLE IF NOT EXISTS item_scavenge_probability_samples (
                sampled_at TIMESTAMPTZ PRIMARY KEY REFERENCES item_price_samples(sampled_at),
                probabilities JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(probabilities) = 'object')
            );
            CREATE TABLE IF NOT EXISTS item_recent_scavenge_scores (
                item_key TEXT PRIMARY KEY,
                score DOUBLE PRECISION NOT NULL CHECK (score >= 0),
                updated_at TIMESTAMPTZ NOT NULL
            );
            CREATE TABLE IF NOT EXISTS player_lootboxes (
                id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                player_id TEXT NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
                rarity TEXT NOT NULL,
                pending_reward JSONB
            );
            CREATE INDEX IF NOT EXISTS player_lootboxes_player_idx ON player_lootboxes (player_id, id);
            CREATE TABLE IF NOT EXISTS player_lootbox_boosts (
                id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                player_id TEXT NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
                bonus_type TEXT NOT NULL,
                multiplier DOUBLE PRECISION NOT NULL CHECK (multiplier > 1),
                duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0)
            );
            CREATE INDEX IF NOT EXISTS player_lootbox_boosts_player_idx ON player_lootbox_boosts (player_id, id);
            CREATE INDEX IF NOT EXISTS player_items_key_idx ON player_items (item_key);
        `);
        const developerId = process.env.DEVELOPER_ID?.trim();
        if (developerId) {
            const developer = await client.query("SELECT 1 FROM players WHERE id=$1", [developerId]);
            if (!developer.rowCount) {
                console.warn(`Mall contribution backfill deferred: developer player ${developerId} does not exist`);
            } else {
                const migration = await client.query(
                    "INSERT INTO bot_shop_resale_contribution_migrations (migration) VALUES ('attribute-existing-stock') ON CONFLICT DO NOTHING RETURNING migration",
                );
                if (migration.rowCount) {
                    await client.query(
                        `INSERT INTO bot_shop_resale_contributions (player_id,item_key,quantity)
                         SELECT $1,item_key,quantity FROM bot_shop_resale_stock WHERE quantity > 0`,
                        [developerId],
                    );
                }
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

export async function getPlayerItems(playerId: string): Promise<OwnedItem[]> {
    const result = await getPool().query<{ item_key: string; quantity: number }>(
        "SELECT item_key, quantity FROM player_items WHERE player_id = $1 ORDER BY item_key",
        [playerId],
    );
    return result.rows.map(({ item_key, quantity }) => ({ key: item_key, quantity }));
}

export interface SaleProtections {
    items: string[];
    categories: string[];
    rarities: string[];
}

export type SaleProtectionKind = "item" | "category" | "rarity";

type SaleProtectionRow = { protected_items: string[]; protected_categories: string[]; protected_rarities: string[] };

function saleProtectionsFromRow(row: SaleProtectionRow): SaleProtections {
    return { items: row.protected_items, categories: row.protected_categories, rarities: row.protected_rarities };
}

export function validSaleProtection(kind: SaleProtectionKind, value: string, enabled: boolean): boolean {
    if (!enabled) return value.length > 0 && value.length <= 128;
    return kind === "item" ? Object.hasOwn(items, value)
        : kind === "category" ? Object.values(ItemCategory).some(category => category === value)
        : Object.values(Rarity).some(rarity => rarity === value);
}

export function isSaleProtected(protections: SaleProtections, key: string, item: Item): boolean {
    return protections.items.includes(key) || protections.categories.includes(item.category)
        || protections.rarities.includes(item.rarity);
}

export async function getSaleProtections(playerId: string): Promise<SaleProtections> {
    const result = await getPool().query<SaleProtectionRow>(
        "SELECT protected_items, protected_categories, protected_rarities FROM player_sale_protections WHERE player_id = $1",
        [playerId],
    );
    return result.rows[0] ? saleProtectionsFromRow(result.rows[0]) : { items: [], categories: [], rarities: [] };
}

async function lockSaleProtections(client: PoolClient, playerId: string): Promise<SaleProtections> {
    await client.query("INSERT INTO player_sale_protections (player_id) VALUES ($1) ON CONFLICT DO NOTHING", [playerId]);
    const result = await client.query<SaleProtectionRow>(
        "SELECT protected_items, protected_categories, protected_rarities FROM player_sale_protections WHERE player_id = $1 FOR UPDATE",
        [playerId],
    );
    if (!result.rows[0]) throw new Error("Sale protections could not be locked");
    return saleProtectionsFromRow(result.rows[0]);
}

export async function setSaleProtection(playerId: string, kind: SaleProtectionKind, value: string, enabled: boolean): Promise<SaleProtections> {
    if (!validSaleProtection(kind, value, enabled)) throw new Error("Invalid sale protection");
    const column = { item: "protected_items", category: "protected_categories", rarity: "protected_rarities" }[kind];
    const result = await getPool().query<SaleProtectionRow>(
        `INSERT INTO player_sale_protections (player_id, ${column}) VALUES ($1, CASE WHEN $3::boolean THEN ARRAY[$2::text] ELSE '{}'::text[] END)
         ON CONFLICT (player_id) DO UPDATE SET ${column} = CASE WHEN $3::boolean
             THEN array_append(array_remove(player_sale_protections.${column}, $2::text), $2::text)
             ELSE array_remove(player_sale_protections.${column}, $2::text) END
         RETURNING protected_items, protected_categories, protected_rarities`,
        [playerId, value, enabled],
    );
    if (!result.rows[0]) throw new Error("Sale protection could not be saved");
    return saleProtectionsFromRow(result.rows[0]);
}

export interface AutoSellSetting {
    unlocked: boolean;
    enabled: boolean;
}

export async function getAutoSellSetting(playerId: string): Promise<AutoSellSetting | null> {
    const result = await getPool().query<{
        data: Pick<Data, "skills" | "prestige">;
        auto_sell: boolean | null;
        auto_sell_prestige: number | null;
    }>(
        `SELECT p.data, s.auto_sell, s.auto_sell_prestige
         FROM players p LEFT JOIN player_scavenge_state s ON s.player_id = p.id WHERE p.id = $1`,
        [playerId],
    );
    const row = result.rows[0];
    if (!row) return null;
    const unlocked = Array.isArray(row.data.skills) && row.data.skills.includes("auto_sell");
    return { unlocked, enabled: unlocked && row.auto_sell === true && row.auto_sell_prestige === (row.data.prestige ?? 0) };
}

export async function setAutoSellSetting(playerId: string, enabled: boolean):
Promise<AutoSellSetting | "missing" | "locked"> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const locked = await client.query("SELECT id FROM players WHERE id = $1 FOR UPDATE", [playerId]);
        if (!locked.rowCount) {
            await client.query("ROLLBACK");
            return "missing";
        }
        const player = await Player.findById(playerId, client);
        if (!player) throw new Error("Player record not found");
        const unlocked = player.skills.includes("auto_sell");
        if (enabled && !unlocked) {
            await client.query("ROLLBACK");
            return "locked";
        }
        await client.query(
            `INSERT INTO player_scavenge_state (player_id, auto_sell, auto_sell_prestige) VALUES ($1, $2, $3)
             ON CONFLICT (player_id) DO UPDATE SET auto_sell = EXCLUDED.auto_sell,
                 auto_sell_prestige = EXCLUDED.auto_sell_prestige`,
            [playerId, enabled, enabled ? player.prestigeLevel : null],
        );
        await client.query("COMMIT");
        return { unlocked, enabled };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

async function addResaleStock(client: PoolClient, playerId: string, key: string, quantity: number): Promise<void> {
    await client.query(`INSERT INTO bot_shop_resale_stock (item_key,quantity) VALUES ($1,$2)
        ON CONFLICT (item_key) DO UPDATE SET quantity=bot_shop_resale_stock.quantity+EXCLUDED.quantity`,
        [key, quantity]);
    await client.query(`INSERT INTO bot_shop_resale_contributions (player_id,item_key,quantity) VALUES ($1,$2,$3)
        ON CONFLICT (player_id,item_key) DO UPDATE SET quantity=bot_shop_resale_contributions.quantity+EXCLUDED.quantity`,
        [playerId, key, quantity]);
}

export async function getItemCirculation(client: Pick<PoolClient, "query"> = getPool()): Promise<Map<string, string>> {
    const result = await client.query<{ item_key: string; quantity: string }>(
        `SELECT item_key, SUM(quantity)::text AS quantity FROM (
            SELECT item_key, quantity::bigint AS quantity FROM player_items
            UNION ALL
            SELECT item_key, quantity::bigint FROM base_items
            UNION ALL
            SELECT item_key, quantity FROM bot_shop_resale_stock
            UNION ALL
            SELECT asset->>'key' AS item_key, (asset->>'quantity')::bigint AS quantity
            FROM auctions WHERE status = 'active' AND asset->>'kind' = 'item'
            UNION ALL
            SELECT asset->>'key' AS item_key, (asset->>'quantity')::bigint AS quantity
            FROM auction_claims WHERE claimed_at IS NULL AND asset->>'kind' = 'item'
            UNION ALL
            SELECT key AS item_key, quantity::bigint AS quantity
            FROM trade_assets WHERE kind='item' AND status IN ('offer','claim')
        ) inventory WHERE item_key <> ALL($1::text[]) GROUP BY item_key`,
        [backpackKeys],
    );
    return new Map(result.rows.map(({ item_key, quantity }) => [item_key, quantity]));
}

export async function getPlayerScavengeState(playerId: string, toolSlots?: number): Promise<ScavengeState> {
    let equippedTools: string[] = [];
    let nextScavengeAt: Date | null = null;
    let backpackKey = "small_pouch";
    if (toolSlots === undefined) {
        const result = await getPool().query<{ equipped_tools: string[]; next_scavenge_at: Date | null; backpack_key: string }>(
            "SELECT equipped_tools, next_scavenge_at, backpack_key FROM player_scavenge_state WHERE player_id = $1",
            [playerId],
        );
        equippedTools = result.rows[0]?.equipped_tools ?? [];
        nextScavengeAt = result.rows[0]?.next_scavenge_at ?? null;
        backpackKey = result.rows[0]?.backpack_key ?? "small_pouch";
    } else {
        const client = await getPool().connect();
        try {
            await client.query("BEGIN");
            const playerRow = await client.query<{ data: Partial<Data> }>(
                "SELECT data FROM players WHERE id = $1 FOR UPDATE", [playerId],
            );
            if (!playerRow.rows[0]) throw new Error("Player does not exist");
            const currentSlots = new Player(playerId, playerId, playerRow.rows[0].data).toolSlots;
            const result = await client.query<{ equipped_tools: string[]; next_scavenge_at: Date | null; backpack_key: string }>(
                "SELECT equipped_tools, next_scavenge_at, backpack_key FROM player_scavenge_state WHERE player_id = $1 FOR UPDATE",
                [playerId],
            );
            equippedTools = result.rows[0]?.equipped_tools ?? [];
            nextScavengeAt = result.rows[0]?.next_scavenge_at ?? null;
            backpackKey = result.rows[0]?.backpack_key ?? "small_pouch";
            if (equippedTools.length > currentSlots) {
                equippedTools = equippedTools.slice(0, currentSlots);
                await client.query(
                    "UPDATE player_scavenge_state SET equipped_tools = $2 WHERE player_id = $1",
                    [playerId, equippedTools],
                );
            }
            await client.query("COMMIT");
        } catch (error) {
            await client.query("ROLLBACK");
            throw error;
        } finally {
            client.release();
        }
    }
    return {
        equippedTools,
        nextScavengeAt: nextScavengeAt?.toISOString() ?? null,
        backpackKey,
    };
}

export async function getPlayerItemBonuses(playerId: string): Promise<ActiveItemBonus[]> {
    const result = await getPool().query<{ bonus_type: string; multiplier: number; expires_at: Date }>(
        `SELECT bonus_type, multiplier, expires_at
         FROM player_item_bonuses WHERE player_id = $1 AND expires_at > now()
         ORDER BY bonus_type`,
        [playerId],
    );
    return result.rows.map(({ bonus_type, multiplier, expires_at }) => ({
        type: bonus_type, multiplier, expiresAt: expires_at.toISOString(),
    }));
}

export async function equipPlayerTool(
    playerId: string,
    toolKey: string,
    replace?: string,
): Promise<"equipped" | "unowned" | "already-equipped" | "full" | "stale"> {
    const tool = tools[toolKey];
    if (!tool) throw new Error(`Unknown tool ${toolKey}`);
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const playerRow = await client.query<{ data: Partial<Data> }>(
            "SELECT data FROM players WHERE id = $1 FOR UPDATE", [playerId],
        );
        if (!playerRow.rows[0]) throw new Error("Player does not exist");
        const toolSlots = new Player(playerId, playerId, playerRow.rows[0].data).toolSlots;
        const owned = await client.query(
            "SELECT 1 FROM player_items WHERE player_id = $1 AND item_key = $2 AND quantity > 0",
            [playerId, toolKey],
        );
        if (!owned.rowCount) {
            await client.query("ROLLBACK");
            return "unowned";
        }
        await client.query(
            "INSERT INTO player_scavenge_state (player_id) VALUES ($1) ON CONFLICT DO NOTHING",
            [playerId],
        );
        const result = await client.query<{ equipped_tools: string[] }>(
            "SELECT equipped_tools FROM player_scavenge_state WHERE player_id = $1 FOR UPDATE",
            [playerId],
        );
        const equipped = result.rows[0]?.equipped_tools ?? [];
        if (equipped.includes(toolKey)) {
            await client.query("ROLLBACK");
            return "already-equipped";
        }
        if (replace !== undefined) {
            if (equipped.length !== toolSlots || !equipped.includes(replace)) {
                await client.query("ROLLBACK");
                return "stale";
            }
            await client.query(
                "UPDATE player_scavenge_state SET equipped_tools = $2 WHERE player_id = $1",
                [playerId, equipped.map(key => key === replace ? toolKey : key)],
            );
            await client.query("COMMIT");
            return "equipped";
        }
        if (equipped.length >= toolSlots) {
            await client.query("ROLLBACK");
            return "full";
        }
        await client.query(
            "UPDATE player_scavenge_state SET equipped_tools = array_append(equipped_tools, $2) WHERE player_id = $1",
            [playerId, toolKey],
        );
        await client.query("COMMIT");
        return "equipped";
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function unequipPlayerTool(
    playerId: string,
    toolKey: string,
): Promise<"unequipped" | "not-equipped"> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT id FROM players WHERE id = $1 FOR UPDATE", [playerId]);
        const result = await client.query<{ equipped_tools: string[] }>(
            "SELECT equipped_tools FROM player_scavenge_state WHERE player_id = $1 FOR UPDATE",
            [playerId],
        );
        const equipped = result.rows[0]?.equipped_tools ?? [];
        if (!equipped.includes(toolKey)) {
            await client.query("ROLLBACK");
            return "not-equipped";
        }
        await client.query(
            "UPDATE player_scavenge_state SET equipped_tools = array_remove(equipped_tools, $2) WHERE player_id = $1",
            [playerId, toolKey],
        );
        await client.query("COMMIT");
        return "unequipped";
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export function calculateScavengeWeights(
    candidates: readonly { key: string; item: Item }[],
    circulation: ReadonlyMap<string, number>,
    equippedTools: readonly Tool[],
    player: Player,
    bonuses: readonly ActiveItemBonus[],
    recentScores: ReadonlyMap<string, number> = new Map(),
): number[] {
    const rarityBonus = bonuses
        .filter(bonus => bonus.type === "scavengeRarity")
        .reduce((multiplier, bonus) => multiplier * bonus.multiplier, 1);
    const rarityOrder = Object.values(Rarity);
    const rarityMultipliers = Object.fromEntries(rarityOrder.map(rarity => [
        rarity,
        equippedTools.reduce((multiplier, tool) =>
            multiplier * (tool.bonus.type === "rarityWeightMultiplier"
                && rarityOrder.indexOf(rarity) >= rarityOrder.indexOf(tool.bonus.minimumRarity)
                ? tool.bonus.multiplier : 1), 1)
            * (rarityOrder.indexOf(rarity) >= rarityOrder.indexOf(Rarity.Rare)
                ? player.scavengeRarityMultiplier * rarityBonus : 1),
    ]));
    // Rarity-wide tool multipliers cancel within each group; they are also applied to the rarity roll above.
    const individualWeights = candidates.map(({ key, item }) => {
        const weight = getScavengeWeight(item, equippedTools);
        const quantity = Math.max(circulation.get(key) ?? 0, recentScores.get(key) ?? 0);
        return { rarity: item.rarity, weight: weight * Math.max(0.1, 1 / Math.sqrt(1 + quantity / 10)) };
    });
    return raritySelectionWeights(individualWeights, rarityMultipliers)
        .map(weight => weight * player.scavengeWeightMultiplier);
}

export function baselineItemWeights(circulation: ReadonlyMap<string, string>, recentScores: ReadonlyMap<string, number>) {
    const candidates = Object.entries(items).filter(([, item]) => item.canScavenge)
        .map(([key, item]) => ({ key, item }));
    const counts = new Map([...circulation].map(([key, quantity]) => [key, Number(quantity)]));
    const weights = calculateScavengeWeights(candidates, counts, [], new Player("Baseline", ""), [], recentScores);
    return { candidates, weights };
}

export function baselineScavengeProbabilities(circulation: ReadonlyMap<string, string>, recentScores: ReadonlyMap<string, number>) {
    const { candidates, weights } = baselineItemWeights(circulation, recentScores);
    const odds = scavengeOdds(weights);
    return new Map(candidates.map(({ key }, index) => [key, odds[index] === null ? 0 : 1 / odds[index]!]));
}

export async function getRecentScavengeScores(
    client: Pick<PoolClient, "query"> = getPool(),
): Promise<Map<string, number>> {
    const result = await client.query<{ item_key: string; score: number }>(
        `SELECT item_key, score * power(0.5::double precision,
            GREATEST(0, EXTRACT(EPOCH FROM (statement_timestamp() - updated_at))) / 604800.0) AS score
         FROM item_recent_scavenge_scores`,
    );
    return new Map(result.rows.map(row => [row.item_key, row.score]));
}

async function recordRecentScavenge(client: PoolClient, key: string): Promise<void> {
    await client.query(
        `INSERT INTO item_recent_scavenge_scores (item_key, score, updated_at)
         VALUES ($1, 1, clock_timestamp())
         ON CONFLICT (item_key) DO UPDATE SET
            score = item_recent_scavenge_scores.score * power(0.5::double precision,
                GREATEST(0, EXTRACT(EPOCH FROM (clock_timestamp() - item_recent_scavenge_scores.updated_at))) / 604800.0) + 1,
            updated_at = GREATEST(item_recent_scavenge_scores.updated_at, clock_timestamp())`,
        [key],
    );
}

function chooseItem(candidates: readonly { key: string; item: Item }[], weights: readonly number[], random: () => number): Item {
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (!Number.isFinite(total) || total <= 0) throw new Error("No scavengable items are available for this tool.");
    let roll = random() * total;
    for (let index = 0; index < candidates.length; index++) {
        roll -= weights[index];
        if (roll < 0) return candidates[index].item;
    }
    return candidates[candidates.length - 1].item;
}

const scavengeRarityExperience: Readonly<Record<Rarity, number>> = {
    [Rarity.Common]: 0,
    [Rarity.Uncommon]: 15,
    [Rarity.Rare]: 40,
    [Rarity.Epic]: 100,
    [Rarity.Legendary]: 250,
    [Rarity.Mythic]: 600,
    [Rarity.Eternal]: 1500,
};

export function scavengeExperience(item: Item, quantity: number, price = item.price): number {
    return (15 + scavengeRarityExperience[item.rarity] + Math.min(1000, Math.floor(Math.sqrt(price) * 3))) * quantity;
}

export function scavengeOdds(weights: readonly number[]): (number | null)[] {
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (!Number.isFinite(total) || total <= 0) throw new Error("No scavengable items are available.");
    return weights.map(weight => weight > 0 ? total / weight : null);
}

export type ScavengeResult =
    | { status: "cooldown"; remainingMs: number; nextScavengeAt: string }
    | { status: "full"; used: number; capacity: number }
    | { status: "found"; finds: ScavengeFind[]; experienceAwarded: number;
        progression: ExperienceResult; equippedTools: string[]; nextScavengeAt: string };

export interface ScavengeFind {
    key: string;
    item: Item;
    price: number;
    quantity: number;
    odds: number;
    pinnedIngredient: boolean;
    autoSale?: { status: "sold"; proceeds: number } | { status: "protected" | "protection-unavailable" };
}

export async function scavengeForPlayer(
    playerId: string,
    random: () => number = Math.random,
): Promise<ScavengeResult> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const playerRow = await client.query("SELECT id FROM players WHERE id = $1 FOR UPDATE", [playerId]);
        if (!playerRow.rowCount) throw new Error("Player record not found");
        const player = await Player.findById(playerId, client);
        if (!player) throw new Error("Player record not found");
        await client.query(
            "INSERT INTO player_scavenge_state (player_id) VALUES ($1) ON CONFLICT DO NOTHING",
            [playerId],
        );
        const stateResult = await client.query<{ equipped_tools: string[]; next_scavenge_at: Date | null; backpack_key: string;
            auto_sell: boolean; auto_sell_prestige: number | null }>(
            "SELECT equipped_tools, next_scavenge_at, backpack_key, auto_sell, auto_sell_prestige FROM player_scavenge_state WHERE player_id = $1 FOR UPDATE",
            [playerId],
        );
        const state = stateResult.rows[0];
        const equippedToolKeys = state.equipped_tools.slice(0, player.toolSlots);
        if (equippedToolKeys.length !== state.equipped_tools.length) {
            await client.query(
                "UPDATE player_scavenge_state SET equipped_tools = $2 WHERE player_id = $1",
                [playerId, equippedToolKeys],
            );
        }
        const now = Date.now();
        const remainingMs = state.next_scavenge_at
            ? state.next_scavenge_at.getTime() - now
            : 0;
        if (state.next_scavenge_at && remainingMs > 0) {
            await client.query("COMMIT");
            return { status: "cooldown", remainingMs, nextScavengeAt: state.next_scavenge_at.toISOString() };
        }
        const backpack = backpacks[state.backpack_key];
        if (!backpack) throw new Error(`Unknown equipped backpack ${state.backpack_key}`);
        const countResult = await client.query<{ used: string }>(
            "SELECT COALESCE(SUM(quantity), 0)::text AS used FROM player_items WHERE player_id = $1",
            [playerId],
        );
        const used = Number(countResult.rows[0].used);
        const available = backpack.capacity - used;
        if (available <= 0) {
            await client.query("COMMIT");
            return { status: "full", used, capacity: backpack.capacity };
        }

        const circulationTotals = await getItemCirculation(client);
        const circulation = new Map([...circulationTotals].map(([key, quantity]) => [key, Number(quantity)]));
        const recentScores = await getRecentScavengeScores(client);
        const equippedTools = equippedToolKeys.map(key => tools[key]).filter((tool): tool is Tool => !!tool);
        const activeResult = await client.query<{ bonus_type: string; multiplier: number }>(
            "SELECT bonus_type, multiplier FROM player_item_bonuses WHERE player_id = $1 AND expires_at > now()",
            [playerId],
        );
        const activeBonuses = activeResult.rows.map(({ bonus_type, multiplier }) => ({
            type: bonus_type, multiplier, expiresAt: "",
        }));
        const candidates = Object.entries(items).filter(([, candidate]) => candidate.canScavenge)
            .map(([key, candidate]) => ({ key, item: candidate }));
        const weights = calculateScavengeWeights(
            candidates,
            circulation,
            equippedTools.slice(0, player.toolSlots),
            player,
            activeBonuses,
            recentScores,
        );
        const extraFindChance = player.scavengeExtraFindChance
            + activeBonuses.filter(bonus => bonus.type === "extraFindChance")
                .reduce((chance, bonus) => chance + bonus.multiplier, 0);
        if (!Number.isFinite(extraFindChance) || extraFindChance < 0) throw new Error("Invalid extra-find bonus");
        const guaranteed = Math.floor(extraFindChance);
        const fraction = extraFindChance - guaranteed;
        const quantity = Math.min(available, 1 + guaranteed + (fraction > 0 && random() < fraction ? 1 : 0));
        const prices = itemPrices(circulationTotals);
        const odds = scavengeOdds(weights);
        const finds = new Map<string, ScavengeFind>();
        for (let roll = 0; roll < quantity; roll++) {
            const item = chooseItem(candidates, weights, random);
            const index = candidates.findIndex(candidate => candidate.item === item);
            const key = candidates[index].key;
            const existing = finds.get(key);
            if (existing) {
                existing.quantity++;
            } else {
                const itemOdds = odds[index];
                if (itemOdds === null) throw new Error("Selected item has zero scavenging probability");
                finds.set(key, { key, item, price: prices.get(key)!, quantity: 1, odds: itemOdds, pinnedIngredient: false });
            }
        }
        const autoSellEnabled = state.auto_sell && state.auto_sell_prestige === player.prestigeLevel
            && player.skills.includes("auto_sell");
        const pinState = autoSellEnabled
            ? await lockRecipePinState(client, playerId)
            : await getRecipePinState(playerId, client);
        const pinnedIngredients = pinnedIngredientKeys(pinState.pinnedRecipes);
        const saleProtections = autoSellEnabled ? await lockSaleProtections(client, playerId) : null;
        let baseExperience = 0;
        // Lock item rows in a consistent order when concurrent searches find multiple types.
        for (const find of [...finds.values()].sort((a, b) => a.key.localeCompare(b.key))) {
            const { key, item, quantity, price } = find;
            find.pinnedIngredient = pinnedIngredients.has(key);
            if (autoSellEnabled && item instanceof Tool) {
                find.autoSale = { status: "protected" };
            } else if (autoSellEnabled && pinState.protectItems && pinState.pinnedRecipes.some(pin => recipeIngredients(pin) === null)) {
                find.autoSale = { status: "protection-unavailable" };
            } else if (autoSellEnabled && ((pinState.protectItems && find.pinnedIngredient)
                || (saleProtections && isSaleProtected(saleProtections, key, item)))) {
                find.autoSale = { status: "protected" };
            } else if (autoSellEnabled) {
                const saleCirculation = new Map(circulationTotals);
                saleCirculation.set(key, (BigInt(saleCirculation.get(key) ?? "0") + BigInt(quantity)).toString());
                const proceeds = itemPrices(saleCirculation).get(key)! * quantity;
                if (!Number.isSafeInteger(proceeds) || !Number.isSafeInteger(player.balance + proceeds)) {
                    throw new Error("Sale balance exceeds supported precision");
                }
                await addResaleStock(client, playerId, key, quantity);
                player.addBalance(proceeds);
                find.autoSale = { status: "sold", proceeds };
            }
            if (find.autoSale?.status !== "sold") {
                await client.query(
                    `INSERT INTO player_items (player_id, item_key, quantity) VALUES ($1, $2, $3)
                     ON CONFLICT (player_id, item_key)
                     DO UPDATE SET quantity = player_items.quantity + EXCLUDED.quantity`,
                    [playerId, key, quantity],
                );
            }
            await recordRecentScavenge(client, key);
            await recordAssetAcquisition(client, "item", key, playerId);
            baseExperience += scavengeExperience(item, quantity, price);
        }
        const voteMultiplier = await getVoteMultiplier(playerId, client);
        const { experienceAwarded, progression } = player.addScavengeExperience(
            baseExperience, voteMultiplier,
        );
        await player.save(client);
        const nextScavengeAt = new Date(now + getScavengeCooldownMs(player));
        await client.query(
            "UPDATE player_scavenge_state SET next_scavenge_at = $2 WHERE player_id = $1",
            [playerId, nextScavengeAt],
        );
        await client.query("COMMIT");
        try {
            await Player.invalidate(playerId);
        } catch (error) {
            console.error("Failed to invalidate player cache after scavenging:", error);
        }
        return { status: "found", finds: [...finds.values()], experienceAwarded, progression,
            equippedTools: equippedToolKeys, nextScavengeAt: nextScavengeAt.toISOString() };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function consumePlayerItem(
    playerId: string,
    itemKey: string,
): Promise<{ status: "used"; bonus: ConsumableBonus } | { status: "xp"; experienceAwarded: number; progression: ExperienceResult } | "unowned" | "not-consumable"> {
    const item = items[itemKey];
    if (!item?.consumableBonus && !item?.experienceConsumable) return "not-consumable";
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT id FROM players WHERE id = $1 FOR UPDATE", [playerId]);
        const result = await client.query<{ quantity: number }>(
            "SELECT quantity FROM player_items WHERE player_id = $1 AND item_key = $2 FOR UPDATE",
            [playerId, itemKey],
        );
        const quantity = result.rows[0]?.quantity ?? 0;
        if (!quantity) {
            await client.query("ROLLBACK");
            return "unowned";
        }
        if (quantity === 1) {
            await client.query("DELETE FROM player_items WHERE player_id = $1 AND item_key = $2", [playerId, itemKey]);
        } else {
            await client.query(
                "UPDATE player_items SET quantity = quantity - 1 WHERE player_id = $1 AND item_key = $2",
                [playerId, itemKey],
            );
        }
        const player = await Player.findById(playerId, client);
        if (!player) throw new Error("Player record not found");
        if (item.experienceConsumable) {
            const reward = item.experienceConsumable;
            const base = reward.type === "flat" ? reward.amount : Math.max(1, Math.floor(
                (reward.type === "current" ? player.experience : player.xpForNextLevel(player.level)) * reward.amount / 100,
            ));
            const result = player.addConsumableExperience(base, await getVoteMultiplier(playerId, client));
            await player.save(client);
            await client.query("COMMIT");
            try {
                await Player.invalidate(playerId);
            } catch (error) {
                console.error("Failed to invalidate player cache after using XP item:", error);
            }
            return { status: "xp", ...result };
        }
        const original = item.consumableBonus;
        if (!original) throw new Error("Consumable has no effect");
        const bonus = { ...original, ...player.improveTemporaryBoost(
            original.multiplier, original.durationMinutes, original.type === "extraFindChance",
        ) };
        await client.query(
            `INSERT INTO player_item_bonuses (player_id, bonus_type, multiplier, expires_at)
             VALUES ($1, $2, $3, now() + ($4 * interval '1 minute'))
             ON CONFLICT (player_id, bonus_type) DO UPDATE SET
               multiplier = CASE WHEN player_item_bonuses.expires_at > now()
                   THEN CASE WHEN EXCLUDED.bonus_type = 'extraFindChance'
                       THEN player_item_bonuses.multiplier + EXCLUDED.multiplier
                       ELSE player_item_bonuses.multiplier * EXCLUDED.multiplier END
                   ELSE EXCLUDED.multiplier END,
               expires_at = GREATEST(player_item_bonuses.expires_at, now()) + ($4 * interval '1 minute')`,
            [playerId, bonus.type, bonus.multiplier, bonus.durationMinutes],
        );
        await client.query("COMMIT");
        return { status: "used", bonus };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function craftPlayerItem(
    playerId: string,
    itemKey: string,
): Promise<{ status: "crafted"; item: Item } | { status: "not-craftable" } | { status: "missing"; item: Item; needed: number; owned: number }> {
    const item = items[itemKey];
    if (!(item instanceof CraftableItem)) return { status: "not-craftable" };
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT id FROM players WHERE id = $1 FOR UPDATE", [playerId]);
        let currentBackpack: Item | undefined;
        if (item instanceof BackpackUpgrade) {
            await client.query(
                "INSERT INTO player_scavenge_state (player_id) VALUES ($1) ON CONFLICT DO NOTHING", [playerId],
            );
            const state = await client.query<{ backpack_key: string }>(
                "SELECT backpack_key FROM player_scavenge_state WHERE player_id = $1 FOR UPDATE", [playerId],
            );
            currentBackpack = backpacks[state.rows[0].backpack_key];
            if (!currentBackpack) throw new Error(`Unknown equipped backpack ${state.rows[0].backpack_key}`);
            if (currentBackpack !== item.previous) {
                await client.query("ROLLBACK");
                return { status: "missing", item: item.previous, needed: 1, owned: 0 };
            }
        }
        const ingredients = [...item.recipe].map(([ingredient, quantity]) => {
            const key = Object.entries(items).find(([, candidate]) => candidate === ingredient)?.[0];
            if (!key) throw new Error(`Crafting ingredient ${ingredient.name} is missing from the item catalog`);
            return {
            key,
            item: ingredient,
            quantity,
            owned: 0,
            };
        });
        for (const ingredient of ingredients) {
            if (ingredient.item === currentBackpack) {
                ingredient.owned = 1;
                continue;
            }
            const result = await client.query<{ quantity: number }>(
                "SELECT quantity FROM player_items WHERE player_id = $1 AND item_key = $2 FOR UPDATE",
                [playerId, ingredient.key],
            );
            const owned = result.rows[0]?.quantity ?? 0;
            if (owned < ingredient.quantity) {
                await client.query("ROLLBACK");
                return { status: "missing", item: ingredient.item, needed: ingredient.quantity, owned };
            }
            ingredient.owned = owned;
        }
        for (const ingredient of ingredients) {
            if (ingredient.item === currentBackpack) continue;
            if (ingredient.owned === ingredient.quantity) {
                await client.query("DELETE FROM player_items WHERE player_id = $1 AND item_key = $2", [playerId, ingredient.key]);
                if (ingredient.item instanceof Tool) {
                    await client.query(
                        "UPDATE player_scavenge_state SET equipped_tools = array_remove(equipped_tools, $2) WHERE player_id = $1",
                        [playerId, ingredient.key],
                    );
                }
            } else {
                await client.query(
                    "UPDATE player_items SET quantity = quantity - $3 WHERE player_id = $1 AND item_key = $2",
                    [playerId, ingredient.key, ingredient.quantity],
                );
            }
        }
        if (item instanceof BackpackUpgrade) {
            await client.query("UPDATE player_scavenge_state SET backpack_key = $2 WHERE player_id = $1", [playerId, itemKey]);
        } else {
            await client.query(
                `INSERT INTO player_items (player_id, item_key, quantity) VALUES ($1, $2, 1)
                 ON CONFLICT (player_id, item_key)
                 DO UPDATE SET quantity = player_items.quantity + 1`,
                [playerId, itemKey],
            );
        }
        await recordAssetAcquisition(client, "item", itemKey, playerId);
        await client.query("COMMIT");
        return { status: "crafted", item };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function sellPlayerItem(
    playerId: string, itemKey: string, amount: number, expectedPrice?: number, confirmed = false,
): Promise<{ status: "sold"; item: Item; amount: number; proceeds: number; unequipped: boolean }
    | { status: "invalid" } | { status: "unowned"; owned: number } | { status: "protected" }
    | { status: "price-changed" } | { status: "protection-unavailable" }
    | { status: "confirmation-required" } | { status: "equipped" }> {
    const item = Object.hasOwn(items, itemKey) ? items[itemKey] : undefined;
    if (item instanceof Tool && !confirmed) return { status: "confirmation-required" };
    const result = await sellItems(playerId, [{ item: itemKey, quantity: amount, expectedPrice }], item instanceof Tool);
    if (result.status === "sold") return { status: "sold", ...result.items[0] };
    if (result.status === "unowned") return { status: "unowned", owned: result.owned };
    if (result.status === "protected") return { status: "protected" };
    if (result.status === "price-changed") return { status: "price-changed" };
    if (result.status === "protection-unavailable") return { status: "protection-unavailable" };
    if (result.status === "equipped") return { status: "equipped" };
    return result;
}

export async function sellPlayerItems(
    playerId: string, selections: readonly { item: string; quantity: number; expectedPrice?: number }[],
): Promise<{ status: "sold"; items: { item: Item; amount: number; proceeds: number; unequipped: boolean }[]; proceeds: number }
    | { status: "invalid" } | { status: "unowned"; key: string; owned: number } | { status: "protected"; key: string }
    | { status: "price-changed"; key: string } | { status: "protection-unavailable" }> {
    const result = await sellItems(playerId, selections, false);
    if (result.status === "equipped") throw new Error("Bulk sale unexpectedly reached the equipped-tool sale path");
    return result;
}

async function sellItems(
    playerId: string, selections: readonly { item: string; quantity: number; expectedPrice?: number }[],
    allowConfirmedToolSale: boolean,
): Promise<{ status: "sold"; items: { item: Item; amount: number; proceeds: number; unequipped: boolean }[]; proceeds: number }
    | { status: "invalid" } | { status: "unowned"; key: string; owned: number } | { status: "protected"; key: string }
    | { status: "price-changed"; key: string } | { status: "protection-unavailable" } | { status: "equipped" }> {
    if (!selections.length || selections.length > Object.keys(items).length) return { status: "invalid" };
    const seen = new Set<string>();
    const entries: { key: string; item: Item; amount: number; expectedPrice?: number; owned: number; proceeds: number; unequipped: boolean }[] = [];
    for (const selection of selections) {
        const item = Object.hasOwn(items, selection.item) ? items[selection.item] : undefined;
        if (!item || item.price <= 0 || !Number.isSafeInteger(selection.quantity) || selection.quantity < 1 || seen.has(selection.item) ||
            (selection.expectedPrice !== undefined && (!Number.isSafeInteger(selection.expectedPrice) || selection.expectedPrice < 1))) {
            return { status: "invalid" };
        }
        seen.add(selection.item);
        entries.push({ key: selection.item, item, amount: selection.quantity, expectedPrice: selection.expectedPrice,
            owned: 0, proceeds: 0, unequipped: false });
    }
    const toolEntry = entries.find(entry => entry.item instanceof Tool);
    if (toolEntry && !allowConfirmedToolSale) return { status: "protected", key: toolEntry.key };
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const locked = await client.query("SELECT id FROM players WHERE id = $1 FOR UPDATE", [playerId]);
        if (!locked.rowCount) throw new Error("Player record not found");
        const pinState = await lockRecipePinState(client, playerId);
        if (pinState.protectItems && pinState.pinnedRecipes.some(key => recipeIngredients(key) === null)) {
            await client.query("ROLLBACK");
            return { status: "protection-unavailable" };
        }
        const protectedKeys = pinState.protectItems ? pinnedIngredientKeys(pinState.pinnedRecipes) : new Set<string>();
        const saleProtections = await lockSaleProtections(client, playerId);
        const protectedEntry = entries.find(entry => protectedKeys.has(entry.key) || isSaleProtected(saleProtections, entry.key, entry.item));
        if (protectedEntry) {
            await client.query("ROLLBACK");
            return { status: "protected", key: protectedEntry.key };
        }
        const player = await Player.findById(playerId, client);
        if (!player) throw new Error("Player record not found");
        if (toolEntry) {
            const state = await client.query<{ equipped_tools: string[] }>(
                "SELECT equipped_tools FROM player_scavenge_state WHERE player_id = $1 FOR UPDATE", [playerId],
            );
            if (state.rows[0]?.equipped_tools.includes(toolEntry.key)) {
                await client.query("ROLLBACK");
                return { status: "equipped" };
            }
        }
        const prices = itemPrices(await getItemCirculation(client));
        let proceeds = 0;
        for (const entry of entries) {
            const result = await client.query<{ quantity: number }>(
                "SELECT quantity FROM player_items WHERE player_id = $1 AND item_key = $2 FOR UPDATE", [playerId, entry.key],
            );
            entry.owned = result.rows[0]?.quantity ?? 0;
            if (entry.amount > entry.owned) {
                await client.query("ROLLBACK");
                return { status: "unowned", key: entry.key, owned: entry.owned };
            }
            const price = prices.get(entry.key)!;
            if (entry.expectedPrice !== undefined && entry.expectedPrice !== price) {
                await client.query("ROLLBACK");
                return { status: "price-changed", key: entry.key };
            }
            entry.proceeds = price * entry.amount;
            proceeds += entry.proceeds;
            if (!Number.isSafeInteger(entry.proceeds) || !Number.isSafeInteger(proceeds)) {
                throw new Error("Sale balance exceeds supported precision");
            }
        }
        if (!Number.isSafeInteger(player.balance + proceeds)) {
            throw new Error("Sale balance exceeds supported precision");
        }
        for (const entry of entries) {
            if (entry.amount === entry.owned) {
                await client.query("DELETE FROM player_items WHERE player_id = $1 AND item_key = $2", [playerId, entry.key]);
            } else {
                await client.query("UPDATE player_items SET quantity = quantity - $3 WHERE player_id = $1 AND item_key = $2",
                    [playerId, entry.key, entry.amount]);
            }
        }
        for (const entry of [...entries].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)) {
            await addResaleStock(client, playerId, entry.key, entry.amount);
        }
        player.addBalance(proceeds);
        await player.save(client);
        await client.query("COMMIT");
        try {
            await Player.invalidate(playerId);
        } catch (error) {
            console.error("Failed to invalidate player cache after selling items:", error);
        }
        return { status: "sold", items: entries.map(({ item, amount, proceeds, unequipped }) => ({ item, amount, proceeds, unequipped })), proceeds };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function getPlayerItemProfile(playerId: string, toolSlots = 1) {
    const [inventory, state, bonuses, circulation] = await Promise.all([
        getPlayerItems(playerId),
        getPlayerScavengeState(playerId, toolSlots),
        getPlayerItemBonuses(playerId),
        getItemCirculation(),
    ]);
    const prices = itemPrices(circulation);
    const backpack = backpacks[state.backpackKey];
    if (!backpack) throw new Error(`Unknown equipped backpack ${state.backpackKey}`);
    return {
        backpack: { key: state.backpackKey, name: backpack.name, capacity: backpack.capacity,
            used: inventory.reduce((sum, item) => sum + item.quantity, 0) },
        items: inventory.map(({ key, quantity }) => {
            const item = Object.hasOwn(items, key) ? items[key] : undefined;
            const consumable = item && describeConsumableBonus(item);
            const effect = item instanceof Tool ? `When equipped: ${describeToolBonus(item)}.`
                : consumable && item?.consumableBonus ? `When used: ${consumable} for ${item.consumableBonus.durationMinutes} minutes.`
                : item?.experienceConsumable ? `When used: ${describeExperienceConsumable(item.experienceConsumable)}. Normal XP bonuses apply.`
                : item?.hatchMinutes ? `Use on an egg in your base Hatchery to remove ${item.hatchMinutes} minute${item.hatchMinutes === 1 ? "" : "s"} of remaining incubation.`
                : item instanceof Backpack || item instanceof BackpackUpgrade ? `When equipped: ${item.capacity} inventory slots.`
                : null;
            return {
                key, name: item?.name ?? key, rarity: item?.rarity ?? null,
                category: item?.category ?? null, price: item ? prices.get(key)! : null, quantity, effect, usable: !!(item?.consumableBonus || item?.experienceConsumable),
            };
        }),
        equippedTools: state.equippedTools.map(key => ({ key, name: tools[key]?.name ?? key,
            description: tools[key] ? describeToolBonus(tools[key]) : `Details unavailable for tool ${key}.` })),
        bonuses,
    };
}
