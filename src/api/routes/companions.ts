import { json, Router } from "express";
import { loadSession } from "../../web/auth.js";
import Player from "../../classes/Player.js";
import { getCompanionCirculation } from "../../game/companions/companionStorage.js";
import { companionCirculationDivisor, companionIdentity, companionPotentialStats, companionSelectionWeights, companionVariants, companions, getCompanion } from "../../resources/companions.js";
import { rarityWeights } from "../../resources/rarities.js";
import { getCompanionCollectionGroups, getCompanionFamily, getCompanionTree, getProfileCompanionInstances, markCompanionInstancesSeen, renameCompanionInstance } from "../../game/companions/companionInstances.js";
import { getCachedAssetHighlights } from "../../game/players/assetHighlights.js";
import { companionAnimationData, companionImageUrl, companionImageVersion, companionPortraitUrl, companionThumbnailData, companionThumbnailSizes, companionThumbnailUrl } from "../../resources/companionImages.js";

const router = Router();

function parseAppearance(gender: unknown, appearance: unknown) {
    if (gender !== undefined && gender !== "M" && gender !== "F") return { error: "Invalid companion gender." } as const;
    if (appearance !== undefined && (appearance !== "pregnant" || gender !== "F")) {
        return { error: "Invalid companion appearance." } as const;
    }
    return { gender, pregnant: appearance === "pregnant" } as const;
}

function pictureCacheControl(requested: unknown, key: string, gender: "M" | "F" | undefined, pregnant: boolean): string {
    return typeof requested === "string" && requested === companionImageVersion(key, gender, pregnant)
        ? "private, max-age=2592000, immutable" : "no-cache";
}

router.get("/notifications", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const user = await loadSession(request.headers.cookie);
    if (!user) { response.status(401).json({ error: "Login required." }); return; }
    response.json({ groups: await getCompanionCollectionGroups(user.id) });
});

router.post("/seen", async (request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    const user = await loadSession(request.headers.cookie);
    if (!user) { response.status(401).json({ error: "Login required." }); return; }
    if (!request.is("application/json") || request.get("X-Requested-With") !== "XMLHttpRequest") {
        response.status(400).json({ error: "Invalid request." }); return;
    }
    response.locals.userId = user.id;
    next();
}, json({ limit: "32kb" }), async (request, response) => {
    const ids: unknown = request.body?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 ||
        !ids.every(id => typeof id === "string" && /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n)) {
        response.status(400).json({ error: "Choose up to 500 valid companion IDs." }); return;
    }
    response.json({ seenIds: await markCompanionInstancesSeen(response.locals.userId, ids) });
});

router.get("/thumbnail/:key", async (request, response) => {
    const appearance = parseAppearance(request.query.gender, request.query.appearance);
    if ("error" in appearance) {
        response.status(400).json({ error: appearance.error });
        return;
    }
    const size = request.query.size === undefined ? 104 : companionThumbnailSizes.find(option => String(option) === request.query.size);
    if (!size) {
        response.status(400).json({ error: "Invalid companion thumbnail size." });
        return;
    }
    const cacheControl = pictureCacheControl(request.query.v, request.params.key, appearance.gender, appearance.pregnant);
    const image = await companionThumbnailData(request.params.key, appearance.gender, appearance.pregnant, size);
    if (!image) {
        response.sendStatus(404);
        return;
    }
    response.setHeader("Cache-Control", cacheControl);
    response.type(image.extension).send(image.data);
});

router.get("/image/:key", async (request, response) => {
    response.vary("Accept");
    const appearance = parseAppearance(request.query.gender, request.query.appearance);
    if ("error" in appearance) {
        response.status(400).json({ error: appearance.error });
        return;
    }
    const { gender, pregnant } = appearance;
    const cacheControl = pictureCacheControl(request.query.v, request.params.key, gender, pregnant);
    if (!companionIdentity(request.params.key)?.variant) {
        const image = await companionAnimationData(request.params.key, "avif", gender, pregnant);
        if (!image) {
            response.sendStatus(404);
            return;
        }
        response.setHeader("Cache-Control", cacheControl);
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
            response.setHeader("Cache-Control", cacheControl);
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
            ...(imageUrl ? { imageUrl, thumbnailUrl: companionThumbnailUrl(key) } : {}) };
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
    const user = await loadSession(request.headers.cookie);
    const inventory: readonly { key: string; quantity: number; newCount?: number; baseQuantity?: number }[] = user?.id === request.params.id
        ? await getCompanionCollectionGroups(user.id) : player.companions;
    response.json({
        companions: inventory.map(entry => {
            const { key, quantity } = entry;
            const companion = getCompanion(key);
            const imageUrl = companionImageUrl(key);
            const thumbnailUrl = imageUrl ? companionThumbnailUrl(key) : undefined;
            return {
                key, quantity, name: companion?.name ?? null, rarity: companion?.rarity ?? null,
                effect: companion?.description ?? null,
                stats: companion?.stats ?? null,
                equipped: player.equippedCompanions.includes(key),
                ...(entry.newCount !== undefined ? { newCount: entry.newCount, baseQuantity: entry.baseQuantity } : {}),
                ...(imageUrl ? { imageUrl } : {}),
                ...(thumbnailUrl ? { thumbnailUrl } : {}),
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
    const user = await loadSession(request.headers.cookie);
    const copies = user?.id === request.params.id
        ? await getProfileCompanionInstances(request.params.id, true)
        : await getProfileCompanionInstances(request.params.id);
    response.json({ companions: copies.map(copy => {
        const companion = getCompanion(copy.key);
        const pregnantImageUrl = copy.gender === "F" && copy.pregnant ? companionImageUrl(copy.key, "F", true) : undefined;
        const imageUrl = pregnantImageUrl ?? companionImageUrl(copy.key, copy.gender);
        const thumbnailUrl = imageUrl ? companionThumbnailUrl(copy.key, copy.gender, Boolean(pregnantImageUrl), 288) : undefined;
        return { ...copy, name: copy.nickname ?? companion?.name ?? null, speciesName: companion?.name ?? null, rarity: companion?.rarity ?? null,
            stats: companion ? companionPotentialStats(companion.stats, copy.potential) : null, effect: companion?.description ?? null,
            ...(imageUrl ? { imageUrl } : {}), ...(thumbnailUrl ? { thumbnailUrl } : {}) };
    }) });
});

router.get("/instances/:id/tree", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (!/^[1-9]\d*$/.test(request.params.id)) {
        response.status(400).json({ error: "Invalid companion." });
        return;
    }
    const user = await loadSession(request.headers.cookie);
    const tree = await getCompanionTree(request.params.id, user?.id ?? null);
    if (!tree) {
        response.status(404).json({ error: "Companion not found." });
        return;
    }
    response.json({
        root: tree.root,
        eggs: tree.eggs.map(egg => ({ ...egg, name: `${getCompanion(egg.key)?.name ?? egg.key} Egg` })),
        members: tree.members.map(member => {
            const companion = getCompanion(member.key);
            const pregnantImageUrl = member.gender === "F" && member.pregnant ? companionImageUrl(member.key, "F", true) : undefined;
            const imageUrl = pregnantImageUrl ?? companionImageUrl(member.key, member.gender);
            const thumbnailUrl = imageUrl ? companionThumbnailUrl(member.key, member.gender, Boolean(pregnantImageUrl), 288) : undefined;
            return { id: member.id, gender: member.gender, name: member.nickname ?? companion?.name ?? member.key,
                speciesName: companion?.name ?? null, pregnant: member.pregnant, fatherId: member.fatherId,
                motherId: member.motherId, ...(imageUrl ? { imageUrl } : {}), ...(thumbnailUrl ? { thumbnailUrl } : {}) };
        }),
    });
});

router.get("/instances/:id/family", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (!/^[1-9]\d*$/.test(request.params.id)) {
        response.status(400).json({ error: "Invalid companion." });
        return;
    }
    const user = await loadSession(request.headers.cookie);
    const family = await getCompanionFamily(request.params.id, user?.id ?? null);
    if (!family) {
        response.status(404).json({ error: "Companion not found." });
        return;
    }
    const describe = (member: { id: string; key: string; gender: "M" | "F"; nickname: string | null; pregnant: boolean }) => {
        const companion = getCompanion(member.key);
        const imageUrl = (member.gender === "F" && member.pregnant ? companionImageUrl(member.key, "F", true) : undefined)
            ?? companionImageUrl(member.key, member.gender);
        return { id: member.id, gender: member.gender, name: member.nickname ?? companion?.name ?? member.key,
            speciesName: companion?.name ?? null, pregnant: member.pregnant, ...(imageUrl ? { imageUrl } : {}) };
    };
    response.json({
        companion: describe(family.companion),
        father: family.father ? describe(family.father) : null, mother: family.mother ? describe(family.mother) : null,
        fatherId: family.fatherId, motherId: family.motherId,
        children: family.children.map(describe),
    });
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

router.get("/wiki/:key/highlights", async (request, response) => {
    if (!getCompanion(request.params.key)) {
        response.status(404).json({ error: "Companion not found" });
        return;
    }
    response.setHeader("Cache-Control", "no-store");
    response.json(await getCachedAssetHighlights("companion", request.params.key));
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
    const imageUrl = companionPortraitUrl(request.params.key);
    const maleImageUrl = companionPortraitUrl(request.params.key, "M");
    const pregnantImageUrl = companionPortraitUrl(request.params.key, "F", true);
    response.setHeader("Cache-Control", "no-store");
    response.json({
        key: request.params.key, name: companion.name, rarity: companion.rarity,
        description: companion.description, lore: companion.lore,
        abilityDescription: companion.abilityDescription, stats: companion.stats,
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
            baseWeight: companions[identity.baseKey].chanceWeight,
            rarityWeight: rarityWeights[companion.rarity],
            circulationDivisor: companionCirculationDivisor(Number(counts.find(item => item.key === identity.baseKey)?.quantity ?? "0")),
            rarityIndividualTotal: Object.entries(companions)
                .filter(([, entry]) => entry.rarity === companion.rarity)
                .reduce((sum, [key, entry]) => sum + entry.chanceWeight
                    / companionCirculationDivisor(Number(counts.find(item => item.key === key)?.quantity ?? "0")), 0),
            adjustedWeight: weight.weight,
            totalWeight: total,
            probabilityPercent: chance,
            bonus: companion.bonus,
        } } : {}),
    });
});

export default router;
