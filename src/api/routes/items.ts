import { json, Router } from "express";
import { loadSession } from "../../web/auth.js";
import Player from "../../classes/Player.js";
import { calculateScavengeWeights, consumePlayerItem, getAutoSellSetting, getItemCirculation, getPlayerItemProfile, getPlayerScavengeState, getRecentScavengeScores, getSaleProtections, scavengeExperience, scavengeForPlayer, scavengeOdds, sellPlayerItem, sellPlayerItems, setAutoSellSetting, setSaleProtection, validSaleProtection } from "../../game/items/itemStorage.js";
import { Backpack, BackpackUpgrade, CraftableItem, describeConsumableBonus, describeExperienceConsumable, describeToolBonus, items, ItemCategory, Tool } from "../../resources/items.js";
import { getLootboxInventory } from "../../game/items/lootboxStorage.js";
import { changeRecipePin, describePinnedRecipes, getRecipePinState, recipeIngredients, setRecipeSaleProtection } from "../../game/items/recipePins.js";
import { itemPrices } from "../../game/items/itemPricing.js";
import { Rarity } from "../../resources/rarities.js";
import { getItemPriceHistory, isPriceHistoryRange } from "../../game/items/itemPriceHistory.js";
import { getAssetHighlights } from "../../game/players/assetHighlights.js";

const router = Router();

function baselineItemWeights(circulation: ReadonlyMap<string, string>, recentScores: ReadonlyMap<string, number>) {
    const candidates = Object.entries(items).filter(([, item]) => item.canScavenge)
        .map(([key, item]) => ({ key, item }));
    const counts = new Map([...circulation].map(([key, quantity]) => [key, Number(quantity)]));
    const weights = calculateScavengeWeights(candidates, counts, [], new Player("Baseline", ""), [], recentScores);
    return { candidates, weights };
}

function itemOdds(circulation: ReadonlyMap<string, string>, recentScores: ReadonlyMap<string, number>): Map<string, number | null> {
    const { candidates, weights } = baselineItemWeights(circulation, recentScores);
    const odds = scavengeOdds(weights);
    return new Map(candidates.map(({ key }, index) => [key, odds[index]]));
}

function serializeItem(key: string, circulation: ReadonlyMap<string, string>, odds: ReadonlyMap<string, number | null>, prices: ReadonlyMap<string, number>) {
    const item = items[key];
    if (!item) return null;
    const consumableEffect = describeConsumableBonus(item);
    const consumableBonus = item.consumableBonus;
    const effect = consumableEffect && consumableBonus
        ? `${consumableEffect} for ${consumableBonus.durationMinutes} minutes.`
        : item.experienceConsumable ? `${describeExperienceConsumable(item.experienceConsumable)}. Normal XP bonuses apply.` : null;

    return {
        key,
        name: item.name,
        description: effect
            ? `${item.description} Bonus effect: ${effect}`
            : item.description,
        rarity: item.rarity,
        category: item.category,
        price: prices.get(key)!,
        odds: odds.get(key) ?? null,
        circulation: item.category === ItemCategory.Backpack ? null : circulation.get(key) ?? "0",
        canScavenge: item.canScavenge,
        source: item instanceof Backpack ? "Starter" : item.canScavenge ? "Scavengable" : "Crafted",
        capacity: item instanceof Backpack || item instanceof BackpackUpgrade ? item.capacity : null,
        recipe: recipeIngredients(key) ?? [],
        toolsWithBonus: item.toolsWithBonus.map(tool => tool.name),
        blacklistTools: item.blacklistTools.map(tool => tool.name),
        toolBonus: item instanceof Tool ? describeToolBonus(item) : null,
        consumableBonus: item.consumableBonus ?? null,
        experienceConsumable: item.experienceConsumable ?? null,
        consumableEffect: effect,
    };
}

router.get("/", async (_request, response) => {
    const [circulation, recentScores] = await Promise.all([getItemCirculation(), getRecentScavengeScores()]);
    const odds = itemOdds(circulation, recentScores);
    const prices = itemPrices(circulation);
    response.setHeader("Cache-Control", "no-store");
    response.json({
        categories: Object.values(ItemCategory),
        items: Object.keys(items).map(key => serializeItem(key, circulation, odds, prices)),
    });
});

router.get("/pins", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const user = await loadSession(request.headers.cookie);
    if (!user) {
        response.status(401).json({ error: "Login required." });
        return;
    }
    response.json(describePinnedRecipes(await getRecipePinState(user.id)));
});

router.get("/sale-protections", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    try {
        const user = await loadSession(request.headers.cookie);
        if (!user) {
            response.status(401).json({ error: "Login required." });
            return;
        }
        response.json({
            ...await getSaleProtections(user.id),
            catalog: Object.entries(items).map(([key, item]) => ({ key, name: item.name, category: item.category, rarity: item.rarity })),
            availableCategories: Object.values(ItemCategory),
            availableRarities: Object.values(Rarity),
        });
    } catch (error) {
        console.error("Failed to load sale protections:", error);
        response.status(500).json({ error: "Could not load sale protections." });
    }
});

router.put("/sale-protections", async (request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    try {
        const user = await loadSession(request.headers.cookie);
        if (!user) {
            response.status(401).json({ error: "Login required." });
            return;
        }
        if (!request.is("application/json") || request.get("X-Requested-With") !== "XMLHttpRequest") {
            response.status(400).json({ error: "Invalid request." });
            return;
        }
        response.locals.userId = user.id;
        next();
    } catch (error) {
        next(error);
    }
}, json({ limit: "4kb" }), async (request, response) => {
    const { kind, value, enabled } = request.body ?? {};
    if ((kind !== "item" && kind !== "category" && kind !== "rarity") || typeof value !== "string"
        || typeof enabled !== "boolean" || !validSaleProtection(kind, value, enabled)) {
        response.status(400).json({ error: "Choose a valid item, category, or rarity." });
        return;
    }
    try {
        response.json(await setSaleProtection(response.locals.userId, kind, value, enabled));
    } catch (error) {
        console.error("Failed to save sale protection:", error);
        response.status(500).json({ error: "Could not save sale protection." });
    }
});

router.get("/auto-sell", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    try {
        const user = await loadSession(request.headers.cookie);
        if (!user) {
            response.status(401).json({ error: "Login required." });
            return;
        }
        const setting = await getAutoSellSetting(user.id);
        if (!setting) {
            response.status(404).json({ error: "Player not found." });
            return;
        }
        response.json(setting);
    } catch (error) {
        console.error("Failed to load auto-sell setting:", error);
        response.status(500).json({ error: "Could not load auto-sell setting." });
    }
});

router.put("/auto-sell", async (request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    try {
        const user = await loadSession(request.headers.cookie);
        if (!user) {
            response.status(401).json({ error: "Login required." });
            return;
        }
        if (!request.is("application/json") || request.get("X-Requested-With") !== "XMLHttpRequest") {
            response.status(400).json({ error: "Invalid request." });
            return;
        }
        response.locals.userId = user.id;
        next();
    } catch (error) {
        next(error);
    }
}, json({ limit: "4kb" }), async (request, response) => {
    if (typeof request.body?.enabled !== "boolean") {
        response.status(400).json({ error: "Choose whether auto-sell is enabled." });
        return;
    }
    try {
        const result = await setAutoSellSetting(response.locals.userId, request.body.enabled);
        if (result === "missing") {
            response.status(404).json({ error: "Player not found." });
        } else if (result === "locked") {
            response.status(409).json({ error: "Unlock the Auto-Sell skill first." });
        } else {
            response.json(result);
        }
    } catch (error) {
        console.error("Failed to save auto-sell setting:", error);
        response.status(500).json({ error: "Could not save auto-sell setting." });
    }
});

router.post("/pins", async (request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    const user = await loadSession(request.headers.cookie);
    if (!user) {
        response.status(401).json({ error: "Login required." });
        return;
    }
    if (!request.is("application/json") || request.get("X-Requested-With") !== "XMLHttpRequest") {
        response.status(400).json({ error: "Invalid request." });
        return;
    }
    response.locals.userId = user.id;
    next();
}, json({ limit: "4kb" }), async (request, response) => {
    const { action, recipe, protectItems } = request.body ?? {};
    if (action === "protection" && typeof protectItems === "boolean") {
        await setRecipeSaleProtection(response.locals.userId, protectItems);
    } else if ((action === "pin" || action === "unpin") && typeof recipe === "string") {
        const result = await changeRecipePin(response.locals.userId, recipe, action);
        if (result !== "updated") {
            const errors = {
                invalid: "That item does not have a recipe.",
                full: "You can pin up to three recipes.",
                "already-pinned": "That recipe is already pinned.",
                "not-pinned": "That recipe is not pinned.",
            };
            response.status(result === "invalid" ? 400 : 409).json({ error: errors[result] });
            return;
        }
    } else {
        response.status(400).json({ error: "Invalid recipe pin request." });
        return;
    }
    response.json(describePinnedRecipes(await getRecipePinState(response.locals.userId)));
});

router.get("/player/:id", async (request, response) => {
    const player = await Player.findById(request.params.id);
    if (!player) {
        response.status(404).json({ error: "Player not found" });
        return;
    }
    response.setHeader("Cache-Control", "no-store");
    const lootboxInventory = await getLootboxInventory(request.params.id);
    response.json({
        ...await getPlayerItemProfile(request.params.id, player.toolSlots),
        lootboxes: { boxes: lootboxInventory.boxes.length, boosts: lootboxInventory.boosts.length },
        toolSlots: player.toolSlots,
    });
});

router.get("/scavenge", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    try {
        const user = await loadSession(request.headers.cookie);
        if (!user) {
            response.status(401).json({ error: "Login required." });
            return;
        }
        const state = await getPlayerScavengeState(user.id);
        response.json({ nextScavengeAt: state.nextScavengeAt, serverTime: Date.now() });
    } catch (error) {
        console.error("Failed to load scavenging cooldown:", error);
        response.status(500).json({ error: "Could not load scavenging cooldown." });
    }
});

router.post("/scavenge", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    try {
        const user = await loadSession(request.headers.cookie);
        if (!user) {
            response.status(401).json({ error: "Login required." });
            return;
        }
        if (!request.is("application/json") || request.get("X-Requested-With") !== "XMLHttpRequest") {
            response.status(400).json({ error: "Invalid request." });
            return;
        }
        const result = await scavengeForPlayer(user.id);
        if (result.status !== "found") {
            response.status(409).json(result.status === "cooldown" ? { ...result, serverTime: Date.now() } : result);
            return;
        }
        response.json({
            status: result.status,
            finds: result.finds.map(find => ({
                item: { key: find.key, name: find.item.name, rarity: find.item.rarity, category: find.item.category },
                quantity: find.quantity, price: find.price, odds: find.odds,
                pinnedIngredient: find.pinnedIngredient, autoSale: find.autoSale ?? null,
            })),
            experienceAwarded: result.experienceAwarded,
            levelsGained: result.progression.levelsGained, skillPointsGained: result.progression.skillPointsGained,
            nextScavengeAt: result.nextScavengeAt,
            serverTime: Date.now(),
        });
    } catch (error) {
        console.error("Failed to scavenge:", error);
        response.status(500).json({ error: "Could not confirm the scavenging result. Check your inventory and cooldown before trying again." });
    }
});

router.post("/sell", async (request, response, next) => {
    const user = await loadSession(request.headers.cookie);
    if (!user) {
        response.status(401).json({ error: "Login required" });
        return;
    }
    if (!request.is("application/json")) {
        response.status(415).json({ error: "Content-Type must be application/json" });
        return;
    }
    response.locals.userId = user.id;
    next();
}, json({ limit: "4kb" }), async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const { item, quantity, expectedPrice } = request.body ?? {};
    if (typeof item !== "string" || !Number.isSafeInteger(quantity) || quantity < 1 ||
        (expectedPrice !== undefined && (!Number.isSafeInteger(expectedPrice) || expectedPrice < 1))) {
        response.status(400).json({ error: "Choose an item and a positive whole-number quantity." });
        return;
    }
    const result = await sellPlayerItem(response.locals.userId, item, quantity, expectedPrice);
    if (result.status === "invalid") {
        response.status(400).json({ error: "That item cannot be sold." });
    } else if (result.status === "unowned") {
        response.status(409).json({ error: `You only own ${result.owned} of that item.`, owned: result.owned });
    } else if (result.status === "protected") {
        response.status(409).json({ error: "That item is protected by your sale settings or as an ingredient in a pinned recipe." });
    } else if (result.status === "price-changed") {
        response.status(409).json({ error: "The item price changed. Refresh and check the new price." });
    } else if (result.status === "protection-unavailable") {
        response.status(409).json({ error: "A pinned recipe is no longer available. Unpin it or disable ingredient protection before selling." });
    } else {
        response.json({ item: result.item.name, quantity: result.amount, proceeds: result.proceeds, unequipped: result.unequipped });
    }
});

router.post(["/use", "/sell-batch"], async (request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    try {
        const user = await loadSession(request.headers.cookie);
        if (!user) {
            response.status(401).json({ error: "Login required." });
            return;
        }
        if (!request.is("application/json") || request.get("X-Requested-With") !== "XMLHttpRequest") {
            response.status(400).json({ error: "Invalid request." });
            return;
        }
        response.locals.userId = user.id;
        next();
    } catch (error) {
        next(error);
    }
}, json({ limit: "64kb" }), async (request, response) => {
    try {
        if (request.path === "/use") {
            const key = request.body?.item;
            const item = typeof key === "string" && Object.hasOwn(items, key) ? items[key] : undefined;
            const bonus = item?.consumableBonus;
            if (!item || (!bonus && !item.experienceConsumable)) {
                response.status(400).json({ error: "That item cannot be used as a consumable." });
                return;
            }
            const result = await consumePlayerItem(response.locals.userId, key);
            if (result === "unowned") {
                response.status(409).json({ error: "You no longer own that item." });
            } else if (result === "not-consumable") {
                response.status(400).json({ error: "That item cannot be used as a consumable." });
            } else if (result.status === "xp") {
                response.json({ item: item.name, experienceAwarded: result.experienceAwarded,
                    level: result.progression.currentLevel, levelsGained: result.progression.levelsGained,
                    skillPointsGained: result.progression.skillPointsGained });
            } else {
                response.json({ item: item.name, effect: describeConsumableBonus(item, result.bonus), durationMinutes: result.bonus.durationMinutes });
            }
            return;
        }
        const selections = request.body?.items;
        if (!Array.isArray(selections) || !selections.length || selections.length > Object.keys(items).length ||
            selections.some(entry => !entry || typeof entry.item !== "string" || !Number.isSafeInteger(entry.quantity) || entry.quantity < 1 ||
                (entry.expectedPrice !== undefined && (!Number.isSafeInteger(entry.expectedPrice) || entry.expectedPrice < 1)))) {
            response.status(400).json({ error: "Choose items and positive whole-number quantities." });
            return;
        }
        const result = await sellPlayerItems(response.locals.userId, selections);
        if (result.status === "invalid") {
            response.status(400).json({ error: "The selection contains an invalid, duplicate, or unsellable item." });
        } else if (result.status === "unowned") {
            response.status(409).json({ error: `You only own ${result.owned} of ${items[result.key].name}. Nothing was sold.`, item: result.key, owned: result.owned });
        } else if (result.status === "protected") {
            response.status(409).json({ error: `${items[result.key].name} is protected by your sale settings or as an ingredient in a pinned recipe. Nothing was sold.`, item: result.key });
        } else if (result.status === "price-changed") {
            response.status(409).json({ error: `${items[result.key].name}'s price changed. Refresh and check the new price. Nothing was sold.`, item: result.key });
        } else if (result.status === "protection-unavailable") {
            response.status(409).json({ error: "A pinned recipe is no longer available. Unpin it or disable ingredient protection. Nothing was sold." });
        } else {
            response.json({ proceeds: result.proceeds, items: result.items.map(entry => ({
                item: entry.item.name, quantity: entry.amount, proceeds: entry.proceeds, unequipped: entry.unequipped,
            })) });
        }
    } catch (error) {
        console.error("Failed to use or sell items:", error);
        response.status(500).json({ error: "Could not confirm the item change. Check your inventory before trying again." });
    }
});

router.get("/:key/price-history", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (!Object.hasOwn(items, request.params.key)) {
        response.status(404).json({ error: "Item not found." });
        return;
    }
    const range = request.query.range ?? "1d";
    if (typeof range !== "string" || !isPriceHistoryRange(range)) {
        response.status(400).json({ error: "Invalid price history range." });
        return;
    }
    try {
        response.json(await getItemPriceHistory(request.params.key, range));
    } catch (error) {
        console.error("Failed to load item price history:", error);
        response.status(500).json({ error: "Could not load price history." });
    }
});

router.get("/:key/highlights", async (request, response) => {
    if (!Object.hasOwn(items, request.params.key)) {
        response.status(404).json({ error: "Item not found" });
        return;
    }
    response.setHeader("Cache-Control", "no-store");
    response.json(await getAssetHighlights("item", request.params.key));
});

router.get("/:key", async (request, response) => {
    const [circulation, recentScores] = await Promise.all([getItemCirculation(), getRecentScavengeScores()]);
    const prices = itemPrices(circulation);
    const item = serializeItem(request.params.key, circulation, itemOdds(circulation, recentScores), prices);
    if (!item) {
        response.status(404).json({ error: "Item not found" });
        return;
    }
    response.setHeader("Cache-Control", "no-store");
    const ingredient = items[request.params.key];
    const usedIn = Object.entries(items).flatMap(([key, candidate]) => {
        if (!(candidate instanceof CraftableItem)) return [];
        const quantity = candidate.recipe.get(ingredient);
        return quantity === undefined ? [] : [{ key, name: candidate.name, quantity }];
    }).sort((a, b) => a.name.localeCompare(b.name));
    const rawDetails = request.query.details === "1" ? (() => {
        const { candidates, weights } = baselineItemWeights(circulation, recentScores);
        const index = candidates.findIndex(candidate => candidate.key === request.params.key);
        const adjustedWeight = index < 0 ? 0 : weights[index];
        const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
        return {
            key: request.params.key,
            basePrice: ingredient.price,
            baseWeight: ingredient.canScavenge ? 1 : 0,
            recentDropScore: ingredient.canScavenge ? recentScores.get(request.params.key) ?? 0 : null,
            adjustedWeight,
            totalWeight,
            probabilityPercent: adjustedWeight / totalWeight * 100,
            baseScavengeExperience: ingredient.canScavenge ? scavengeExperience(ingredient, 1, prices.get(request.params.key)!) : null,
            consumableBonus: ingredient.consumableBonus ?? null,
            experienceConsumable: ingredient.experienceConsumable ?? null,
            toolBonus: ingredient instanceof Tool ? ingredient.bonus : null,
        };
    })() : undefined;
    response.json({ ...item, usedIn, ...(rawDetails ? { rawDetails } : {}) });
});

export default router;
