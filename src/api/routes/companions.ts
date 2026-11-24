import { Router } from "express";
import { loadSession } from "../../auth.js";
import Player from "../../classes/Player.js";
import { getCompanionCirculation } from "../../companionStorage.js";
import { companionCirculationDivisor, companionIdentity, companionSelectionWeights, companionVariants, companions, getCompanion } from "../../resources/companions.js";
import { rarityWeights } from "../../resources/rarities.js";

const router = Router();

router.get("/circulation", async (_request, response) => {
    const counts = await getCompanionCirculation();
    const byKey = new Map(counts.map(({ key, quantity }) => [key, quantity]));
    const weights = companionSelectionWeights(counts);
    const total = weights.reduce((sum, entry) => sum + entry.weight, 0);
    const odds = new Map(weights.map(({ key, weight }) => [key, weight > 0 ? total / weight : null]));
    const catalog = Object.entries(companions).map(([key, companion]) => {
        const chance = odds.get(key);
        if (chance === undefined) throw new Error(`Missing companion selection weight: ${key}`);
        return { key, name: companion.name, rarity: companion.rarity, quantity: byKey.get(key) ?? "0", odds: chance };
    });
    const retired = counts.filter(({ key }) => !Object.hasOwn(companions, key))
        .map(({ key, quantity }) => ({ key, name: null, rarity: null, quantity, odds: null }));
    response.setHeader("Cache-Control", "no-store");
    response.json({ companions: [...catalog, ...retired] });
});

router.get("/mine", async (request, response) => {
    const user = await loadSession(request.headers.cookie);
    if (!user) {
        response.status(401).json({ error: "Login required" });
        return;
    }
    const player = await Player.findById(user.id);
    if (!player) {
        response.status(404).json({ error: "Player not found" });
        return;
    }
    response.setHeader("Cache-Control", "no-store");
    response.json({ companions: player.companions });
});

router.get("/player/:id", async (request, response) => {
    const player = await Player.findById(request.params.id);
    if (!player) {
        response.status(404).json({ error: "Player not found" });
        return;
    }
    response.setHeader("Cache-Control", "no-store");
    response.json({
        companions: player.companions.map(({ key, quantity }) => {
            const companion = getCompanion(key);
            return {
                key, quantity, name: companion?.name ?? null, rarity: companion?.rarity ?? null,
                effect: companion?.description ?? null,
                stats: companion?.stats ?? null,
                equipped: player.equippedCompanions.includes(key),
            };
        }),
    });
});

router.get("/wiki/:key", async (request, response) => {
    const companion = getCompanion(request.params.key);
    if (!companion) {
        response.status(404).json({ error: "Companion not found" });
        return;
    }
    const counts = await getCompanionCirculation();
    const identity = companionIdentity(request.params.key);
    if (!identity) throw new Error("Missing companion identity");
    const weights = companionSelectionWeights(counts);
    const weight = weights.find(item => item.key === identity.baseKey);
    if (!weight) throw new Error("Missing companion selection weight");
    const total = weights.reduce((sum, item) => sum + item.weight, 0);
    const chance = weight.weight / total * (identity.variant ? 1 / companionVariants[identity.variant].denominator : 1) * 100;
    response.setHeader("Cache-Control", "no-store");
    response.json({
        key: request.params.key, name: companion.name, rarity: companion.rarity,
        description: companion.description, stats: companion.stats,
        quantity: counts.find(item => item.key === identity.baseKey)?.quantity ?? "0",
        weight: weight.weight, percentage: chance,
        variant: identity.variant ? companionVariants[identity.variant] : null,
        variants: [
            { key: identity.baseKey, name: "Normal", multiplier: 1, denominator: null },
            ...Object.entries(companionVariants).map(([variant, details]) => ({
                key: `${identity.baseKey}~${variant}`, ...details,
            })),
        ],
        ...(request.query.details === "1" ? { rawDetails: {
            key: request.params.key,
            baseWeight: 1,
            rarityWeight: rarityWeights[companion.rarity],
            circulationDivisor: companionCirculationDivisor(Number(counts.find(item => item.key === identity.baseKey)?.quantity ?? "0")),
            rarityIndividualTotal: Object.entries(companions)
                .filter(([, entry]) => entry.rarity === companion.rarity)
                .reduce((sum, [key]) => sum + 1
                    / companionCirculationDivisor(Number(counts.find(item => item.key === key)?.quantity ?? "0")), 0),
            adjustedWeight: weight.weight,
            totalWeight: total,
            probabilityPercent: chance,
            bonus: companion.bonus,
        } } : {}),
    });
});

export default router;
