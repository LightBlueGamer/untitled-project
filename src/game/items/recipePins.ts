import type { PoolClient } from "pg";
import { getPool } from "../../core/database.js";
import { CraftableItem, items } from "../../resources/items.js";

const itemKeys = new Map(Object.entries(items).map(([key, item]) => [item, key]));
const maxPinnedRecipes = 3;

export interface RecipePinState {
    pinnedRecipes: string[];
    protectItems: boolean;
}

export function recipeIngredients(key: string): { key: string; name: string; quantity: number }[] | null {
    const item = Object.hasOwn(items, key) ? items[key] : undefined;
    if (!(item instanceof CraftableItem)) return null;
    return [...item.recipe].map(([ingredient, quantity]) => {
        const ingredientKey = itemKeys.get(ingredient);
        if (!ingredientKey) throw new Error(`Crafting ingredient ${ingredient.name} is missing from the item catalog`);
        return { key: ingredientKey, name: ingredient.name, quantity };
    });
}

export function pinnedIngredientKeys(pins: readonly string[]): Set<string> {
    return new Set(pins.flatMap(key => (recipeIngredients(key) ?? []).map(ingredient => ingredient.key)));
}

export function describePinnedRecipes(state: RecipePinState) {
    return {
        recipes: state.pinnedRecipes.map(key => ({
            key,
            name: Object.hasOwn(items, key) ? items[key].name : key,
            ingredients: recipeIngredients(key),
        })),
        protectItems: state.protectItems,
    };
}

export async function getRecipePinState(playerId: string, client: Pick<PoolClient, "query"> = getPool()): Promise<RecipePinState> {
    const result = await client.query<{ pinned_recipes: string[]; protect_items: boolean }>(
        "SELECT pinned_recipes, protect_items FROM player_recipe_pins WHERE player_id = $1", [playerId],
    );
    return result.rows[0]
        ? { pinnedRecipes: result.rows[0].pinned_recipes, protectItems: result.rows[0].protect_items }
        : { pinnedRecipes: [], protectItems: false };
}

export async function lockRecipePinState(client: PoolClient, playerId: string): Promise<RecipePinState> {
    await client.query("INSERT INTO player_recipe_pins (player_id) VALUES ($1) ON CONFLICT DO NOTHING", [playerId]);
    const result = await client.query<{ pinned_recipes: string[]; protect_items: boolean }>(
        "SELECT pinned_recipes, protect_items FROM player_recipe_pins WHERE player_id = $1 FOR UPDATE", [playerId],
    );
    if (!result.rows[0]) throw new Error("Recipe pin settings could not be locked");
    return { pinnedRecipes: result.rows[0].pinned_recipes, protectItems: result.rows[0].protect_items };
}

export async function changeRecipePin(playerId: string, key: string, action: "pin" | "unpin"):
Promise<"updated" | "invalid" | "full" | "already-pinned" | "not-pinned"> {
    if (action === "pin" && !recipeIngredients(key)) return "invalid";
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const state = await lockRecipePinState(client, playerId);
        const exists = state.pinnedRecipes.includes(key);
        const result = action === "pin"
            ? exists ? "already-pinned" : state.pinnedRecipes.length >= maxPinnedRecipes ? "full" : "updated"
            : exists ? "updated" : "not-pinned";
        if (result === "updated") {
            const pins = action === "pin" ? [...state.pinnedRecipes, key] : state.pinnedRecipes.filter(pin => pin !== key);
            await client.query("UPDATE player_recipe_pins SET pinned_recipes = $2 WHERE player_id = $1", [playerId, pins]);
        }
        await client.query("COMMIT");
        return result;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function setRecipeSaleProtection(playerId: string, enabled: boolean): Promise<void> {
    await getPool().query(
        `INSERT INTO player_recipe_pins (player_id, protect_items) VALUES ($1, $2)
         ON CONFLICT (player_id) DO UPDATE SET protect_items = EXCLUDED.protect_items`, [playerId, enabled],
    );
}
