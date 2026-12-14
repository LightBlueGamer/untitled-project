import { afterAll, beforeAll, describe, expect, test } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { vi } from "vitest";

vi.mock("../src/core/database.js", () => ({
    getPool: () => ({
        query: vi.fn(async (sql: string) => ({
            rows: sql.includes("FROM item_recent_scavenge_scores")
                ? [{ item_key: "iron_ore", score: 100 }]
                : [{ item_key: "iron_ore", quantity: "17" }],
        })),
    }),
}));

vi.mock("../src/game/items/itemPriceHistory.js", async (importOriginal) => ({
    ...await importOriginal<typeof import("../src/game/items/itemPriceHistory.js")>(),
    getItemPriceHistory: vi.fn(),
}));
vi.mock("../src/game/players/assetHighlights.js", () => ({ getCachedAssetHighlights: vi.fn() }));

import router from "../src/api/routes/items.js";
import { getItemPriceHistory } from "../src/game/items/itemPriceHistory.js";
import { getCachedAssetHighlights } from "../src/game/players/assetHighlights.js";
import { CraftableItem, ItemCategory, items, Tool } from "../src/resources/items.js";
import Player from "../src/classes/Player.js";
import { calculateScavengeWeights, scavengeExperience, scavengeOdds } from "../src/game/items/itemStorage.js";

let server: Server;
let url: string;

beforeAll(async () => {
    const app = express();
    app.use("/api/items", router);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    url = `http://127.0.0.1:${address.port}/api/items`;
});

afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

describe("item API", () => {
    test("serves ownership highlights for valid items", async () => {
        const highlights = { recent: null, top: { id: "1", name: "Player", quantity: "3" } };
        vi.mocked(getCachedAssetHighlights).mockResolvedValueOnce(highlights);
        const response = await fetch(`${url}/wild_berries/highlights`);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.json()).toEqual(highlights);
        expect(getCachedAssetHighlights).toHaveBeenCalledWith("item", "wild_berries");
        expect((await fetch(`${url}/missing/highlights`)).status).toBe(404);
    });
    test("validates and serves item price history without caching", async () => {
        const history = { range: "1w" as const, startedAt: null, samples: [] };
        vi.mocked(getItemPriceHistory).mockResolvedValueOnce(history);
        const response = await fetch(`${url}/iron_ore/price-history?range=1w`);
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.json()).toEqual(history);
        expect(getItemPriceHistory).toHaveBeenCalledWith("iron_ore", "1w");
        expect((await fetch(`${url}/missing/price-history`)).status).toBe(404);
        expect((await fetch(`${url}/iron_ore/price-history?range=bad`)).status).toBe(400);
        expect((await fetch(`${url}/iron_ore/price-history?range=1h&range=1d`)).status).toBe(400);
        vi.mocked(getItemPriceHistory).mockResolvedValueOnce({ ...history, range: "1d" });
        expect((await fetch(`${url}/iron_ore/price-history`)).status).toBe(200);
        expect(getItemPriceHistory).toHaveBeenLastCalledWith("iron_ore", "1d");
    });
    test("serializes the public item catalog, categories, recipes and tool rules", async () => {
        const response = await fetch(url);
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        const data = await response.json();
        expect(data.categories).toEqual(Object.values(ItemCategory));
        expect(data.items).toHaveLength(Object.keys(items).length);
        expect(data.items.find(item => item.key === "iron_ore").circulation).toBe("17");
        expect(data.items.find(item => item.key === "potato")).toMatchObject({
            name: "Potato", rarity: "Common", category: ItemCategory.Consumable,
            canScavenge: true, odds: expect.any(Number),
            description: expect.stringContaining("Adds a 3% chance to find an extra item"),
        });
        expect(data.items.find(item => item.key === "iron_pick").circulation).toBe("0");
        const candidates = Object.entries(items).filter(([, item]) => item.canScavenge)
            .map(([key, item]) => ({ key, item }));
        const weights = calculateScavengeWeights(candidates, new Map([["iron_ore", 17]]), [], new Player("Test", "1"), [], new Map([["iron_ore", 100]]));
        const ironIndex = candidates.findIndex(candidate => candidate.key === "iron_ore");
        expect(data.items.find(item => item.key === "iron_ore").odds).toBeCloseTo(scavengeOdds(weights)[ironIndex]!);
        expect(data.items.find(item => item.key === "iron_pick").odds).toBeNull();
        expect(data.items.find(item => item.key === "small_pouch")).toMatchObject({ source: "Starter", capacity: 10, circulation: null, recipe: [] });
        expect(data.items.find(item => item.key === "shoulder_bag")).toMatchObject({
            source: "Crafted", capacity: 20, circulation: null, recipe: expect.arrayContaining([{ key: "small_pouch", name: "Small Pouch", quantity: 1 }]),
        });
        expect(data.items.find(item => item.key === "iron_ore")).not.toHaveProperty("weight");
        expect(data.items.find(item => item.key === "healing_balm")).toMatchObject({
            name: "Healing Balm",
            category: ItemCategory.Consumable,
            canScavenge: false,
            recipe: [
                { key: "wild_berries", name: "Wild Berries", quantity: 3 },
                { key: "moonleaf", name: "Moonleaf", quantity: 1 },
            ],
        });
        expect(data.items.find(item => item.key === "healing_balm").description)
            .toContain("Bonus effect: Increases Rare-or-better item weights by 1.1× for 30 minutes.");
        expect(data.items.find(item => item.key === "trail_rations").description)
            .toContain("Adds a 5% chance to find an extra item");
        expect(data.items.find(item => item.key === "current_xp_tome_common")).toMatchObject({
            experienceConsumable: { type: "current", amount: 5 },
            description: expect.stringContaining("5% of current level progress"),
        });
        expect(data.items.find(item => item.key === "hatch_crystal_common")).toMatchObject({
            category: ItemCategory.Consumable, canScavenge: true, recipe: [],
            description: expect.stringContaining("Use on an egg in your base Hatchery"),
        });
        expect(data.items.find(item => item.key === "hatch_crystal_uncommon")).toMatchObject({
            canScavenge: true,
            recipe: expect.arrayContaining([{ key: "hatch_crystal_common", name: "Common Hatch Crystal", quantity: 2 }]),
        });
        for (const item of data.items.filter(item => item.category === ItemCategory.Consumable)) {
            expect(item.description).toContain(item.key.startsWith("hatch_crystal_") ? "Use on an egg in your base Hatchery" : "Bonus effect:");
            expect(item.description).not.toMatch(/scavengeRarity|extraFindChance/);
        }
        expect(data.items.find(item => item.key === "iron_ore").toolsWithBonus).toContain("Iron Pick");
        expect(data.items.find(item => item.key === "wild_berries").blacklistTools).toContain("Iron Pick");
        const tool = data.items.find(item => item.key === "iron_pick");
        expect(items.iron_pick).toBeInstanceOf(Tool);
        expect(tool.toolBonus).toContain("Material");
        for (const entry of data.items) {
            for (const ingredient of entry.recipe) {
                expect(items[ingredient.key]?.name).toBe(ingredient.name);
            }
        }
    });

    test("returns an item detail or a clear not-found response", async () => {
        const response = await fetch(`${url}/iron_pick`);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
            name: "Iron Pick",
            category: ItemCategory.Tool,
            circulation: "0",
            toolBonus: expect.stringContaining("Material"),
            recipe: expect.arrayContaining([{ key: "iron_ore", name: "Iron Ore", quantity: expect.any(Number) }]),
        });

        const missing = await fetch(`${url}/missing`);
        expect(missing.status).toBe(404);
        expect(await missing.json()).toEqual({ error: "Item not found" });
    });

    test("returns optional raw baseline weights and experience for scavengable and crafted items", async () => {
        const normal = await (await fetch(`${url}/iron_ore`)).json();
        expect(normal).not.toHaveProperty("rawDetails");
        const detail = await (await fetch(`${url}/iron_ore?details=1`)).json();
        const candidates = Object.entries(items).filter(([, item]) => item.canScavenge).map(([key, item]) => ({ key, item }));
        const weights = calculateScavengeWeights(candidates, new Map([["iron_ore", 17]]), [], new Player("Test", "1"), [], new Map([["iron_ore", 100]]));
        const weight = weights[candidates.findIndex(candidate => candidate.key === "iron_ore")];
        expect(detail.rawDetails).toMatchObject({
            key: "iron_ore", basePrice: 18, baseWeight: 1, recentDropScore: 100, adjustedWeight: weight,
            totalWeight: weights.reduce((sum, value) => sum + value, 0),
            baseScavengeExperience: scavengeExperience(items.iron_ore, 1, detail.price),
        });
        expect(detail.price).not.toBe(detail.rawDetails.basePrice);
        expect(detail.rawDetails.probabilityPercent).toBeCloseTo(100 / detail.odds);
        const tome = await (await fetch(`${url}/required_xp_tome_rare?details=1`)).json();
        expect(tome.rawDetails.experienceConsumable).toEqual({ type: "required", amount: 3 });
        const crafted = await (await fetch(`${url}/iron_pick?details=1`)).json();
        expect(crafted.rawDetails).toMatchObject({ basePrice: items.iron_pick.price, recentDropScore: null, adjustedWeight: 0, probabilityPercent: 0, baseScavengeExperience: null });
        expect(crafted.rawDetails.toolBonus).toEqual(items.iron_pick.bonus);
    });

    test("item details list every recipe using the item with its required quantity", async () => {
        for (const key of ["wild_berries", "small_pouch", "shoulder_bag"]) {
            const response = await fetch(`${url}/${key}`);
            const detail = await response.json();
            const expected = Object.entries(items).flatMap(([recipeKey, item]) => {
                if (!(item instanceof CraftableItem)) return [];
                const quantity = item.recipe.get(items[key]);
                return quantity === undefined ? [] : [{ key: recipeKey, name: item.name, quantity }];
            }).sort((a, b) => a.name.localeCompare(b.name));
            expect(expected.length).toBeGreaterThan(0);
            expect(detail.usedIn).toEqual(expected);
        }
        expect((await (await fetch(`${url}/small_pouch`)).json()).usedIn)
            .toContainEqual({ key: "shoulder_bag", name: "Shoulder Bag", quantity: 1 });
        const unusedKey = Object.keys(items).find(key => !Object.values(items)
            .some(item => item instanceof CraftableItem && item.recipe.has(items[key])));
        expect(unusedKey).toBeDefined();
        expect((await (await fetch(`${url}/${unusedKey}`)).json()).usedIn).toEqual([]);
    });
});
