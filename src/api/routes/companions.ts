import { json, Router } from "express";
import { loadSession } from "../../auth.js";
import Player from "../../classes/Player.js";
import { getCompanionCirculation } from "../../companionStorage.js";
import { companionCirculationDivisor, companionIdentity, companionPotentialStats, companionSelectionWeights, companionVariants, companions, getCompanion } from "../../resources/companions.js";
import { rarityWeights } from "../../resources/rarities.js";
import { getProfileCompanionInstances, renameCompanionInstance } from "../../companionInstances.js";
import { companionAnimationData, companionImageUrl } from "../../resources/companionImages.js";

const router = Router();

router.get("/image/:key", async (request, response) => {
    response.vary("Accept");
    const gender = request.query.gender;
    if (gender !== undefined && gender !== "M" && gender !== "F") {
        response.status(400).json({ error: "Invalid companion gender." });
        return;
    }
    const appearance = request.query.appearance;
    if (appearance !== undefined && (appearance !== "pregnant" || gender !== "F")) {
        response.status(400).json({ error: "Invalid companion appearance." });
        return;
    }
    const pregnant = appearance === "pregnant";
    if (!companionIdentity(request.params.key)?.variant) {
        const image = await companionAnimationData(request.params.key, "avif", gender, pregnant);
        if (!image) {
            response.sendStatus(404);
            return;
        }
        if (typeof image.attachment === "string") response.sendFile(image.attachment);
        else response.type(image.extension).send(image.attachment);
        return;
    }
    const formats = [
        { mime: "image/avif", format: "avif" },
        { mime: "image/webp", format: "webp" },
        { mime: "image/apng", format: "apng" },
        { mime: "image/gif", format: "gif" },
    ] as const;
    const advertised = request.get("Accept") ? request.accepts() : null;
    const supported = formats.filter(entry => !advertised || entry.format === "gif" || advertised.includes(entry.mime));
    const accepted = request.accepts(supported.map(entry => entry.mime));
    if (!accepted) {
        response.sendStatus(406);
        return;
    }
    const candidates = supported.filter(entry => entry.mime === accepted || request.accepts(entry.mime));
    candidates.sort((a, b) => Number(b.mime === accepted) - Number(a.mime === accepted));
    const errors: unknown[] = [];
    for (const { format } of candidates) {
        try {
            const image = await companionAnimationData(request.params.key, format, gender, pregnant);
            if (!image) {
                response.sendStatus(404);
                return;
            }
            if (typeof image.attachment === "string") response.sendFile(image.attachment);
            else response.type(image.extension).send(image.attachment);
            return;
        } catch (error) {
            console.error(`Failed to encode companion image as ${format}:`, error);
            errors.push(error);
        }
    }
    throw new AggregateError(errors, "Failed to encode companion image in any acceptable format");
});

router.get("/circulation", async (_request, response) => {
    const counts = await getCompanionCirculation();
    const byKey = new Map(counts.map(({ key, quantity }) => [key, quantity]));
    const weights = companionSelectionWeights(counts);
    const total = weights.reduce((sum, entry) => sum + entry.weight, 0);
    const odds = new Map(weights.map(({ key, weight }) => [key, weight > 0 ? total / weight : null]));
    const catalog = Object.entries(companions).map(([key, companion]) => {
        const chance = odds.get(key);
        if (chance === undefined) throw new Error(`Missing companion selection weight: ${key}`);
        const imageUrl = companionImageUrl(key);
        return { key, name: companion.name, rarity: companion.rarity, quantity: byKey.get(key) ?? "0", odds: chance,
            ...(imageUrl ? { imageUrl } : {}) };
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
            const imageUrl = companionImageUrl(key);
            return {
                key, quantity, name: companion?.name ?? null, rarity: companion?.rarity ?? null,
                effect: companion?.description ?? null,
                stats: companion?.stats ?? null,
                equipped: player.equippedCompanions.includes(key),
                ...(imageUrl ? { imageUrl } : {}),
            };
        }),
    });
});

router.get("/player/:id/instances", async (request, response) => {
    const player = await Player.findById(request.params.id);
    if (!player) {
        response.status(404).json({ error: "Player not found" });
        return;
    }
    response.setHeader("Cache-Control", "no-store");
    response.json({ companions: (await getProfileCompanionInstances(request.params.id)).map(copy => {
        const companion = getCompanion(copy.key);
        const imageUrl = companionImageUrl(copy.key, copy.gender);
        return { ...copy, name: copy.nickname ?? companion?.name ?? null, speciesName: companion?.name ?? null, rarity: companion?.rarity ?? null,
            stats: companion ? companionPotentialStats(companion.stats, copy.potential) : null, effect: companion?.description ?? null,
            ...(imageUrl ? { imageUrl } : {}) };
    }) });
});

router.post("/instances/:id/name", async (request, response, next) => {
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
    response.setHeader("Cache-Control", "no-store");
    const name = request.body?.name;
    if (!/^[1-9]\d*$/.test(request.params.id) || typeof name !== "string" ||
        Array.from(name.trim()).length > 32 || /[\p{Cc}\p{Cf}]/u.test(name)) {
        response.status(400).json({ error: "Use a name of up to 32 characters without control characters, or leave it blank to reset." });
        return;
    }
    const nickname = name.trim() || null;
    if (!await renameCompanionInstance(response.locals.userId, request.params.id, nickname)) {
        response.status(404).json({ error: "Companion not found in your collection." });
        return;
    }
    response.json({ nickname });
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
    const imageUrl = companionImageUrl(request.params.key);
    const maleImageUrl = companionImageUrl(request.params.key, "M");
    const pregnantImageUrl = companionImageUrl(request.params.key, "F", true);
    response.setHeader("Cache-Control", "no-store");
    response.json({
        key: request.params.key, name: companion.name, rarity: companion.rarity,
        description: companion.description, stats: companion.stats,
        ...(imageUrl ? { imageUrl } : {}),
        ...(maleImageUrl ? { maleImageUrl } : {}),
        ...(pregnantImageUrl ? { pregnantImageUrl } : {}),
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
