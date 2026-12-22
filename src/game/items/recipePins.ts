import type { PoolClient } from "pg";
import { getPool } from "../../core/database.js";
import { Backpack, BackpackUpgrade, CraftableItem, items } from "../../resources/items.js";
import { ADVISORY_LOCKS } from "../../core/advisoryLocks.js";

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

export async function initializeRecipeNotifications(): Promise<void> {
    const recipes = Object.keys(items).flatMap(key => {
        const ingredients = recipeIngredients(key);
        return ingredients ? ingredients.map(ingredient => ({
            recipe_key: key, recipe_name: items[key].name, item_key: ingredient.key, quantity: ingredient.quantity,
            equipped: items[ingredient.key] instanceof Backpack || items[ingredient.key] instanceof BackpackUpgrade,
        })) : [];
    });
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.recipePinsSetup]);
        await client.query(`
            CREATE TABLE IF NOT EXISTS notification_recipe_ingredients (
                recipe_key TEXT NOT NULL, recipe_name TEXT NOT NULL, item_key TEXT NOT NULL, quantity INTEGER NOT NULL,
                equipped BOOLEAN NOT NULL DEFAULT false,
                PRIMARY KEY (recipe_key,item_key)
            );
            ALTER TABLE notification_recipe_ingredients ADD COLUMN IF NOT EXISTS equipped BOOLEAN NOT NULL DEFAULT false;
            CREATE TABLE IF NOT EXISTS notification_recipe_state (
                player_id TEXT NOT NULL, recipe_key TEXT NOT NULL, ready BOOLEAN NOT NULL,
                PRIMARY KEY (player_id,recipe_key)
            );
        `);
        await client.query("DELETE FROM notification_recipe_ingredients");
        await client.query(`INSERT INTO notification_recipe_ingredients (recipe_key,recipe_name,item_key,quantity,equipped)
            SELECT recipe_key,recipe_name,item_key,quantity,equipped FROM jsonb_to_recordset($1::jsonb)
            AS r(recipe_key text,recipe_name text,item_key text,quantity integer,equipped boolean)`, [JSON.stringify(recipes)]);
        await client.query(`
            CREATE OR REPLACE FUNCTION notification_recipe_is_ready(owner_id TEXT, recipe_id TEXT)
            RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
                SELECT NOT EXISTS (
                    SELECT 1 FROM notification_recipe_ingredients i LEFT JOIN player_items s
                        ON s.player_id=owner_id AND s.item_key=i.item_key
                    WHERE i.recipe_key=recipe_id AND
                        CASE WHEN i.equipped THEN
                            CASE WHEN i.item_key=COALESCE((SELECT backpack_key FROM player_scavenge_state
                                WHERE player_id=owner_id),'small_pouch') THEN 1 ELSE 0 END
                        ELSE COALESCE(s.quantity,0) END < i.quantity
                )
            $$;
            INSERT INTO notification_recipe_state (player_id,recipe_key,ready)
            SELECT p.player_id, pin.key, notification_recipe_is_ready(p.player_id,pin.key)
            FROM player_recipe_pins p CROSS JOIN LATERAL unnest(p.pinned_recipes) AS pin(key)
            WHERE EXISTS (SELECT 1 FROM notification_recipe_ingredients i WHERE i.recipe_key=pin.key)
            ON CONFLICT DO NOTHING;
            CREATE OR REPLACE FUNCTION notification_refresh_recipes(owner_id TEXT, changed_key TEXT) RETURNS void LANGUAGE plpgsql AS $$
            DECLARE
                recipe RECORD;
                was_ready BOOLEAN;
                is_ready BOOLEAN;
            BEGIN
                FOR recipe IN
                    SELECT DISTINCT i.recipe_key, i.recipe_name
                    FROM notification_recipe_ingredients i
                    JOIN player_recipe_pins p ON p.player_id=owner_id AND i.recipe_key=ANY(p.pinned_recipes)
                    WHERE i.item_key=changed_key
                    ORDER BY i.recipe_key
                LOOP
                    INSERT INTO notification_recipe_state (player_id,recipe_key,ready)
                    VALUES (owner_id,recipe.recipe_key,false) ON CONFLICT DO NOTHING;
                    SELECT ready INTO was_ready FROM notification_recipe_state
                        WHERE player_id=owner_id AND recipe_key=recipe.recipe_key FOR UPDATE;
                    SELECT notification_recipe_is_ready(owner_id,recipe.recipe_key) INTO is_ready;
                    UPDATE notification_recipe_state SET ready=is_ready
                        WHERE player_id=owner_id AND recipe_key=recipe.recipe_key;
                    IF is_ready AND NOT was_ready THEN
                        WITH preference AS (
                            SELECT mode FROM notification_preferences WHERE user_id=owner_id AND type='recipe_ready' AND mode<>'off'
                        ), created AS (
                            INSERT INTO notifications (user_id,title,message,link)
                            SELECT owner_id,'Recipe ready','You have all ingredients for ' || recipe.recipe_name || '.',
                                '/profile?tab=items' FROM preference RETURNING id
                        )
                        INSERT INTO notification_push_queue (notification_id,type)
                            SELECT created.id,'recipe_ready' FROM created,preference WHERE preference.mode='push';
                    END IF;
                END LOOP;
            END $$;
            CREATE OR REPLACE FUNCTION notification_check_recipe_inventory() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                PERFORM notification_refresh_recipes(COALESCE(NEW.player_id,OLD.player_id),COALESCE(NEW.item_key,OLD.item_key));
                RETURN NULL;
            END $$;
            CREATE OR REPLACE FUNCTION notification_check_recipe_backpack() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                IF TG_OP='INSERT' OR OLD.backpack_key IS DISTINCT FROM NEW.backpack_key THEN
                    PERFORM notification_refresh_recipes(NEW.player_id,COALESCE(OLD.backpack_key,'small_pouch'));
                    PERFORM notification_refresh_recipes(NEW.player_id,NEW.backpack_key);
                END IF;
                RETURN NULL;
            END $$;
            DROP TRIGGER IF EXISTS notification_recipe_inventory ON player_items;
            -- Evaluate the final inventory at commit, not intermediate crafting or transfer steps.
            CREATE CONSTRAINT TRIGGER notification_recipe_inventory
                AFTER INSERT OR UPDATE OR DELETE ON player_items DEFERRABLE INITIALLY DEFERRED
                FOR EACH ROW EXECUTE FUNCTION notification_check_recipe_inventory();
            DROP TRIGGER IF EXISTS notification_recipe_backpack ON player_scavenge_state;
            CREATE CONSTRAINT TRIGGER notification_recipe_backpack
                AFTER INSERT OR UPDATE ON player_scavenge_state DEFERRABLE INITIALLY DEFERRED
                FOR EACH ROW EXECUTE FUNCTION notification_check_recipe_backpack();
        `);
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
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
        await client.query("SELECT id FROM players WHERE id=$1 FOR UPDATE", [playerId]);
        const state = await lockRecipePinState(client, playerId);
        const exists = state.pinnedRecipes.includes(key);
        const result = action === "pin"
            ? exists ? "already-pinned" : state.pinnedRecipes.length >= maxPinnedRecipes ? "full" : "updated"
            : exists ? "updated" : "not-pinned";
        if (result === "updated") {
            const pins = action === "pin" ? [...state.pinnedRecipes, key] : state.pinnedRecipes.filter(pin => pin !== key);
            await client.query("UPDATE player_recipe_pins SET pinned_recipes = $2 WHERE player_id = $1", [playerId, pins]);
            if (action === "pin") {
                await client.query(`INSERT INTO notification_recipe_state (player_id,recipe_key,ready)
                    SELECT $1,$2,notification_recipe_is_ready($1,$2)
                    ON CONFLICT (player_id,recipe_key) DO UPDATE SET ready=EXCLUDED.ready`, [playerId, key]);
            } else {
                await client.query("DELETE FROM notification_recipe_state WHERE player_id=$1 AND recipe_key=$2", [playerId, key]);
            }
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
