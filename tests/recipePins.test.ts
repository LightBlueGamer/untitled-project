import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import pg from "pg";
import express from "express";
import type { Server } from "node:http";

const mocks = vi.hoisted(() => ({ pool: null as pg.Pool | null, user: { id: "owner" } as { id: string } | null }));
vi.mock("../src/core/database.js", () => ({
    getPool: () => {
        if (!mocks.pool) throw new Error("Test database is not initialized");
        return mocks.pool;
    },
    getCache: () => ({ del: async () => 1 }),
}));
vi.mock("../src/web/auth.js", () => ({ loadSession: async () => mocks.user }));

import { initializeCompanionStorage } from "../src/game/companions/companionStorage.js";
import { initializeItemStorage, scavengeForPlayer, sellPlayerItem, sellPlayerItems } from "../src/game/items/itemStorage.js";
import { changeRecipePin, getRecipePinState, initializeRecipeNotifications, setRecipeSaleProtection } from "../src/game/items/recipePins.js";
import { initializeNotifications } from "../src/game/players/notifications.js";
import router from "../src/api/routes/items.js";
import { initializeAssetHighlights } from "../src/game/players/assetHighlights.js";
import { initializeVoteStorage } from "../src/game/players/voteStorage.js";

const databaseUrl = process.env.TEST_POSTGRES_URL;
const integration = databaseUrl ? describe : describe.skip;

integration("pinned recipes with PostgreSQL", () => {
    const schema = `test_recipe_pins_${process.pid}_${Date.now()}`;
    let admin: pg.Pool;
    let server: Server;
    let base: string;

    beforeAll(async () => {
        admin = new pg.Pool({ connectionString: databaseUrl });
        await admin.query(`CREATE SCHEMA ${schema}`);
        mocks.pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
        await mocks.pool.query("CREATE TABLE players (id TEXT PRIMARY KEY, data JSONB NOT NULL)");
        await initializeAssetHighlights();
        await mocks.pool.query("CREATE TABLE auctions (status TEXT, asset JSONB); CREATE TABLE auction_claims (claimed_at TIMESTAMPTZ, asset JSONB)");
        await mocks.pool.query("CREATE TABLE base_items (item_key TEXT, quantity BIGINT); CREATE TABLE trade_assets (key TEXT, quantity BIGINT, kind TEXT, status TEXT)");
        await initializeCompanionStorage();
        await initializeItemStorage();
        await initializeNotifications();
        await initializeRecipeNotifications();
        await initializeVoteStorage();
        await mocks.pool.query("INSERT INTO players (id, data) VALUES ('owner', '{\"name\":\"Owner\"}'), ('scavenger', '{\"name\":\"Scavenger\"}')");
        const app = express();
        app.use("/api/items", router);
        server = app.listen(0);
        await new Promise<void>(resolve => server.once("listening", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing test server address");
        base = `http://127.0.0.1:${address.port}/api/items`;
    });

    afterAll(async () => {
        if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        await mocks.pool?.end();
        if (admin) {
            await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
            await admin.end();
        }
    });

    test("API authenticates and validates pins, and concurrent requests cannot exceed three", async () => {
        const post = (body: object, headers = { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" }) =>
            fetch(`${base}/pins`, { method: "POST", headers, body: JSON.stringify(body) });
        mocks.user = null;
        expect((await fetch(`${base}/pins`)).status).toBe(401);
        expect((await post({ action: "pin", recipe: "iron_pick" })).status).toBe(401);
        mocks.user = { id: "owner" };
        expect((await post({ action: "pin", recipe: "iron_pick" }, { "Content-Type": "application/json", "X-Requested-With": "" })).status).toBe(400);
        expect((await post({ action: "pin", recipe: "fieldstone" })).status).toBe(400);
        expect((await post({ action: "pin", recipe: "__proto__" })).status).toBe(400);
        const results = await Promise.all(["iron_pick", "amber_lantern", "healing_balm", "trail_rations"].map(recipe => post({ action: "pin", recipe, playerId: "other" })));
        expect(results.filter(result => result.status === 200)).toHaveLength(3);
        expect(results.filter(result => result.status === 409)).toHaveLength(1);
        const state = await getRecipePinState("owner");
        expect(state.pinnedRecipes).toHaveLength(3);
        expect((await post({ action: "pin", recipe: state.pinnedRecipes[0] })).status).toBe(409);
        const response = await fetch(`${base}/pins`);
        expect(response.headers.get("cache-control")).toBe("no-store");
        const data = await response.json();
        expect(data.recipes).toHaveLength(3);
        expect(data.recipes[0].ingredients.length).toBeGreaterThan(0);
        expect((await getRecipePinState("other")).pinnedRecipes).toEqual([]);
        expect((await post({ action: "protection", protectItems: "yes" })).status).toBe(400);
        expect((await post({ action: "protection", protectItems: true })).status).toBe(200);
        expect((await getRecipePinState("owner")).protectItems).toBe(true);
        expect((await post({ action: "unpin", recipe: state.pinnedRecipes[0] })).status).toBe(200);
        expect((await post({ action: "unpin", recipe: state.pinnedRecipes[0] })).status).toBe(409);
    });

    test("sale protection API persists simultaneous choices and blocks bot sales for the session owner", async () => {
        const put = (kind: string, value: string, enabled: boolean) => fetch(`${base}/sale-protections`, {
            method: "PUT", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
            body: JSON.stringify({ kind, value, enabled, playerId: "other" }),
        });
        mocks.user = null;
        expect((await fetch(`${base}/sale-protections`)).status).toBe(401);
        mocks.user = { id: "owner" };
        const results = await Promise.all([
            put("item", "wild_berries", true),
            put("category", "Material", true),
            put("rarity", "Rare", true),
        ]);
        expect(results.map(result => result.status)).toEqual([200, 200, 200]);
        const result = await fetch(`${base}/sale-protections`);
        expect(await result.json()).toMatchObject({ items: ["wild_berries"], categories: ["Material"], rarities: ["Rare"] });
        expect(await sellPlayerItem("owner", "wild_berries", 1)).toEqual({ status: "protected" });
        expect(await sellPlayerItem("owner", "fieldstone", 1)).toEqual({ status: "protected" });
        expect(await sellPlayerItem("owner", "amber_shard", 1)).toEqual({ status: "protected" });
        await Promise.all([
            put("item", "wild_berries", false),
            put("category", "Material", false),
            put("rarity", "Rare", false),
        ]);
    });

    test("protects overlapping ingredients in single and atomic batch sales, and releases them on unpin or disabling", async () => {
        for (const key of (await getRecipePinState("owner")).pinnedRecipes) await changeRecipePin("owner", key, "unpin");
        await changeRecipePin("owner", "iron_pick", "pin");
        await changeRecipePin("owner", "amber_lantern", "pin");
        await setRecipeSaleProtection("owner", true);
        await mocks.pool!.query("INSERT INTO player_items (player_id, item_key, quantity) VALUES ('owner', 'fieldstone', 3), ('owner', 'wild_berries', 3)");
        expect(await sellPlayerItem("owner", "fieldstone", 1)).toEqual({ status: "protected" });
        expect(await sellPlayerItems("owner", [{ item: "wild_berries", quantity: 1 }, { item: "fieldstone", quantity: 1 }]))
            .toEqual({ status: "protected", key: "fieldstone" });
        const stock = await mocks.pool!.query("SELECT item_key, quantity FROM player_items WHERE player_id = 'owner' ORDER BY item_key");
        expect(stock.rows).toEqual([{ item_key: "fieldstone", quantity: 3 }, { item_key: "wild_berries", quantity: 3 }]);
        await changeRecipePin("owner", "iron_pick", "unpin");
        expect(await sellPlayerItem("owner", "fieldstone", 1)).toEqual({ status: "protected" });
        await changeRecipePin("owner", "amber_lantern", "unpin");
        expect(await sellPlayerItem("owner", "fieldstone", 1)).toMatchObject({ status: "sold" });
        await changeRecipePin("owner", "iron_pick", "pin");
        await setRecipeSaleProtection("owner", false);
        expect(await sellPlayerItem("owner", "fieldstone", 1)).toMatchObject({ status: "sold" });
    });

    test("scavenging reports whether the found item is a pinned ingredient", async () => {
        await changeRecipePin("scavenger", "healing_balm", "pin");
        const found = await scavengeForPlayer("scavenger", () => 0);
        expect(found).toMatchObject({ status: "found", finds: [{ key: "wild_berries", pinnedIngredient: true }] });
        await changeRecipePin("scavenger", "healing_balm", "unpin");
        await mocks.pool!.query("UPDATE player_scavenge_state SET next_scavenge_at = NULL WHERE player_id = 'scavenger'");
        const unpinned = await scavengeForPlayer("scavenger", () => 0);
        expect(unpinned).toMatchObject({ status: "found", finds: [{ key: "wild_berries", pinnedIngredient: false }] });
    });

    test("a sale waits for an in-flight protection change and observes the committed setting", async () => {
        await mocks.pool!.query("INSERT INTO players (id, data) VALUES ('concurrent', '{\"name\":\"Concurrent\"}')");
        await mocks.pool!.query("INSERT INTO player_items (player_id, item_key, quantity) VALUES ('concurrent', 'fieldstone', 1)");
        await changeRecipePin("concurrent", "iron_pick", "pin");
        const client = await mocks.pool!.connect();
        try {
            await client.query("BEGIN");
            await client.query("SELECT player_id FROM player_recipe_pins WHERE player_id = 'concurrent' FOR UPDATE");
            let finished = false;
            const sale = sellPlayerItem("concurrent", "fieldstone", 1).then(result => { finished = true; return result; });
            await new Promise(resolve => setTimeout(resolve, 50));
            expect(finished).toBe(false);
            await client.query("UPDATE player_recipe_pins SET protect_items = true WHERE player_id = 'concurrent'");
            await client.query("COMMIT");
            expect(await sale).toEqual({ status: "protected" });
        } finally {
            await client.query("ROLLBACK");
            client.release();
        }
    });

    test("an unavailable pinned recipe fails closed while protection is enabled", async () => {
        await mocks.pool!.query("INSERT INTO player_recipe_pins (player_id, pinned_recipes, protect_items) VALUES ('owner', ARRAY['retired_recipe'], true) ON CONFLICT (player_id) DO UPDATE SET pinned_recipes = EXCLUDED.pinned_recipes, protect_items = true");
        expect(await sellPlayerItem("owner", "wild_berries", 1)).toEqual({ status: "protection-unavailable" });
        expect(await changeRecipePin("owner", "retired_recipe", "unpin")).toBe("updated");
        expect(await sellPlayerItem("owner", "wild_berries", 1)).toMatchObject({ status: "sold" });
    });
});
