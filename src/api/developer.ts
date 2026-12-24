import { Router } from "express";
import { debugTopics, getDebugLogs, isCasinoViewEnabled, isDebugEnabled, setCasinoViewEnabled, setDebugSetting } from "../web/debugSettings.js";
import { refreshBotShop } from "../game/economy/botShop.js";
import { getPool } from "../core/database.js";
import { emptyProfile, houseDebugEstimate, houseGameView, houseLearningTactics, type HouseGame, type PlayerProfile } from "../game/casino/houseLearnsGame.js";
import { houseBotLive, houseBotPondering, houseBotThinking } from "../game/casino/houseLearnsStorage.js";
import { contextualTactics, contextKey, showdownKey, type LearningStreet, type Observation } from "../game/casino/houseLearnsLearning.js";
import {
    companions, type Companion, type CompanionBonus, type CompanionElement,
    type CompanionFoodChainType, type CompanionStats,
} from "../resources/companions.js";
import { Rarity } from "../resources/rarities.js";
import { companionImageUrl } from "../resources/companionImages.js";
import { getCompanionCatalogEditTimes, saveCompanionDefinition } from "../game/companions/companionCatalog.js";
import { imageSize } from "image-size";
import { addBetaTester, listBetaTesters, removeBetaTester } from "../game/players/betaTesters.js";
import { AccountDeletionError, listDeletionRequests, reviewDeletion } from "../game/players/accountDeletion.js";
import { notDeletedPlayer } from "../game/players/deletedPlayers.js";

const router = Router();

const bonusTypes: readonly CompanionBonus["type"][] = [
    "experienceMultiplier", "balanceMultiplier", "casinoPayoutMultiplier", "experienceFlat",
    "balanceFlat", "skillPointsFlat", "rareEncounterWeightMultiplier",
];
const foodChainTypes: readonly CompanionFoodChainType[] = ["prey", "predator"];
const companionElements: readonly CompanionElement[] = ["fire", "water", "earth", "plants", "electricity", "air"];

function text(value: unknown, label: string, max: number): string {
    if (typeof value !== "string" || !value.trim() || /[\p{Cc}\p{Cf}]/u.test(value) || Array.from(value).length > max) {
        throw new Error(`${label} must be non-empty and no more than ${max} characters.`);
    }
    return value.trim();
}

function finiteNumber(value: unknown, label: string, min: number, max: number, integer = false): number {
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
        throw new Error(`${label} is invalid.`);
    }
    return value;
}

function parseCompanion(body: Record<string, unknown>): Companion {
    const rawStats = body.stats;
    if (!rawStats || typeof rawStats !== "object") throw new Error("Stats are required.");
    const statsInput = rawStats as Record<string, unknown>;
    const stats = Object.fromEntries(["HP", "DMG", "DEF", "SPD", "CRIT"].map(stat =>
        [stat, finiteNumber(statsInput[stat], stat, 0, 1_000_000, true)])) as unknown as CompanionStats;
    if (stats.HP < 1) throw new Error("HP must be at least 1.");
    const rawBonus = body.bonus;
    if (!rawBonus || typeof rawBonus !== "object") throw new Error("Ability buff is required.");
    const bonusInput = rawBonus as Record<string, unknown>;
    if (typeof bonusInput.type !== "string" || !bonusTypes.includes(bonusInput.type as CompanionBonus["type"])) {
        throw new Error("Choose a valid ability buff.");
    }
    const type = bonusInput.type as CompanionBonus["type"];
    const multiplier = type.endsWith("Multiplier");
    const bonus = {
        type,
        ...(multiplier
            ? { multiplier: finiteNumber(bonusInput.multiplier, "Multiplier", 0.01, 100) }
            : { amount: finiteNumber(bonusInput.amount, "Amount", 0, 1_000_000, type === "skillPointsFlat") }),
    } as CompanionBonus;
    if (typeof body.rarity !== "string" || !Object.values(Rarity).includes(body.rarity as Rarity)) {
        throw new Error("Choose a valid rarity.");
    }
    const lore = text(body.lore, "Lore", 1_500);
    const abilityDescription = text(body.abilityDescription, "Ability description", 500);
    const foodChainType = body.foodChainType;
    if (foodChainType !== null && !foodChainTypes.includes(foodChainType as CompanionFoodChainType)) {
        throw new Error("Choose a valid prey/predator type.");
    }
    const elements = body.elements;
    if (!Array.isArray(elements) || !elements.every(element =>
        typeof element === "string" && companionElements.includes(element as CompanionElement))
        || new Set(elements).size !== elements.length) {
        throw new Error("Choose one or more valid elemental types without duplicates, or leave the elements empty.");
    }
    return {
        name: text(body.name, "Name", 80),
        lore,
        abilityDescription,
        description: `${lore} ${abilityDescription}`,
        stats,
        bonus,
        rarity: body.rarity as Rarity,
        chanceWeight: finiteNumber(body.chanceWeight, "Base weight", 0.000001, 1_000_000),
        foodChainType: foodChainType as CompanionFoodChainType | null,
        elements: elements as CompanionElement[],
    };
}

function parseImage(value: unknown, label: string): { data: Buffer; extension: string } | null | undefined {
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (typeof value !== "string") throw new Error(`${label} image is invalid.`);
    const match = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if (!match || value.length > 7_000_000) throw new Error(`${label} image must be PNG, JPEG, WEBP or GIF and at most 5 MB.`);
    const data = Buffer.from(match[2], "base64");
    if (!data.length || data.length > 5 * 1024 * 1024) throw new Error(`${label} image must be at most 5 MB.`);
    const dimensions = imageSize(data);
    const extension = match[1] === "jpeg" ? "jpg" : match[1];
    if (dimensions.type !== extension) throw new Error(`${label} image contents do not match its file type.`);
    if (dimensions.width > 4096 || dimensions.height > 4096 || dimensions.width * dimensions.height > 16_000_000) {
        throw new Error(`${label} image is too large.`);
    }
    return { data, extension };
}

/** Previews are simulations, so they are cached per match revision rather than recomputed on every poll. */
const previews = new Map<string, ReturnType<typeof houseDebugEstimate>>();
function cachedPreview(id: string, revision: number, compute: () => ReturnType<typeof houseDebugEstimate>) {
    const key = `${id}:${revision}`;
    let preview = previews.get(key);
    if (!preview) {
        preview = compute();
        previews.set(key, preview);
        if (previews.size > 100) previews.delete(previews.keys().next().value!);
    }
    return preview;
}

// Cheap, database-free snapshot of what the bot is doing right now; polled several times a second.
router.get("/house-learns/live-bot", (request, response) => {
    const match = typeof request.query.match === "string" ? request.query.match : "";
    response.json({ live: match ? houseBotLive(match) : null });
});

router.get("/house-learns/players/:id/live", async (request, response) => {
    try {
        const result = await getPool().query<{
            id: string; status: string; revision: number; deadline: Date; state: HouseGame;
            player: PlayerProfile | null; global: PlayerProfile | null;
        }>(
            `SELECT m.id, m.status, m.revision, m.deadline, m.state, personal.data AS player, shared.data AS global
             FROM house_learns_matches m
             LEFT JOIN house_learns_profiles personal ON personal.id='player:' || m.player_id
             LEFT JOIN house_learns_profiles shared ON shared.id='global'
             WHERE m.player_id=$1 AND m.status <> 'refunded'
             ORDER BY (m.status='active') DESC, m.created_at DESC LIMIT 1`,
            [request.params.id],
        );
        const match = result.rows[0];
        if (!match) {
            response.json({ match: null });
            return;
        }
        const thinking = match.status === "active" ? houseBotThinking(match.id) : null;
        const pondering = match.status === "active" ? houseBotPondering(match.id) : null;
        if (request.query.match === match.id && request.query.revision === String(match.revision) &&
            request.query.status === match.status) {
            response.json({ unchanged: true });
            return;
        }
        const view = houseGameView(match.state);
        response.json({
            match: {
                id: match.id, status: match.status, revision: match.revision, deadline: match.deadline,
                game: {
                    ...view,
                    player: { chips: view.player.chips, bet: view.player.bet },
                    bot: { ...view.bot, hole: match.state.seats[1].hole },
                    // The table shows the bot's estimate of the player's hand, so only board cards are highlighted for the player.
                    showdown: view.showdown && {
                        ...view.showdown,
                        player: { ...view.showdown.player, cards: view.showdown.player.cards.filter(card => view.board.includes(card)) },
                    },
                },
                shuffle: match.state.shoe?.shuffle ?? 1,
                remaining: match.state.deck.length,
                reasoning: match.state.reasoning ?? [],
                thinking,
                pondering,
                preview: match.status === "active"
                    ? cachedPreview(match.id, match.revision, () => houseDebugEstimate(match.state, match.player ?? undefined, match.global ?? undefined))
                    : null,
            },
        });
    } catch (error) {
        console.error("Failed to load House Learns live diagnostics:", error);
        response.status(500).json({ error: "Could not load the live game." });
    }
});

router.get("/house-learns/players", async (request, response) => {
    const search = request.query.search;
    const after = request.query.after;
    if ((search !== undefined && (typeof search !== "string" || search.length > 100)) ||
        (after !== undefined && (typeof after !== "string" || after.length > 100))) {
        response.status(400).json({ error: "Invalid search or cursor." });
        return;
    }
    try {
        const result = await getPool().query<{ id: string; name: string; learned: boolean }>(
            `SELECT p.id, COALESCE(NULLIF(p.data->>'name',''), p.id) AS name,
                    (h.id IS NOT NULL) AS learned
             FROM players p LEFT JOIN house_learns_profiles h ON h.id='player:' || p.id
             WHERE p.id > $2 AND ${notDeletedPlayer("p.id")} AND (strpos(lower(p.id), lower($1)) > 0
                OR strpos(lower(COALESCE(p.data->>'name','')), lower($1)) > 0)
             ORDER BY p.id LIMIT 21`,
            [search?.trim() ?? "", after ?? ""],
        );
        const players = result.rows.slice(0, 20);
        response.json({ players, next: result.rows.length > 20 ? players[players.length - 1].id : null });
    } catch (error) {
        console.error("Failed to search House Learns players:", error);
        response.status(500).json({ error: "Could not search players." });
    }
});

router.get("/house-learns/players/:id", async (request, response) => {
    try {
        const result = await getPool().query<{ id: string; name: string; player: PlayerProfile | null; global: PlayerProfile | null }>(
            `SELECT p.id, COALESCE(NULLIF(p.data->>'name',''), p.id) AS name,
                    personal.data AS player, shared.data AS global
             FROM players p
             LEFT JOIN house_learns_profiles personal ON personal.id='player:' || p.id
             LEFT JOIN house_learns_profiles shared ON shared.id='global'
             WHERE p.id=$1 AND ${notDeletedPlayer("p.id")}`,
            [request.params.id],
        );
        const row = result.rows[0];
        if (!row) {
            response.status(404).json({ error: "Player not found." });
            return;
        }
        const player = row.player ?? emptyProfile();
        const global = row.global ?? emptyProfile();
        const tactics = houseLearningTactics(player, global);
        const streets: LearningStreet[] = ["preflop", "flop", "turn", "river"];
        const situations = streets.flatMap(street => [false, true].flatMap(facing => [false, true].map(large => {
            const observation: Observation = { street, facing, large, move: "raise" };
            const key = showdownKey(observation);
            return {
                street, facing, large,
                playerActions: player.context?.actions[contextKey(street, facing)] ?? null,
                globalActions: global.context?.actions[contextKey(street, facing)] ?? null,
                playerShowdowns: player.context?.showdowns[key] ?? null,
                globalShowdowns: global.context?.showdowns[key] ?? null,
                tactics: contextualTactics(player, global, observation, tactics.foldRate, tactics.bluffChance),
                checkTactics: !facing && !large
                    ? contextualTactics(player, global, { ...observation, move: "call" }, tactics.foldRate, tactics.bluffChance)
                    : null,
            };
        })));
        response.json({ id: row.id, name: row.name, player, global, tactics, situations });
    } catch (error) {
        console.error("Failed to load House Learns profile:", error);
        response.status(500).json({ error: "Could not load the learning profile." });
    }
});

router.post("/bot-shop/refresh", async (request, response) => {
    if (!request.is("application/json") || request.get("X-Requested-With") !== "XMLHttpRequest") {
        response.status(400).json({ error: "JSON and X-Requested-With are required." });
        return;
    }
    try {
        await refreshBotShop();
        response.json({ ok: true });
    } catch (error) {
        console.error("Failed to refresh bot shop:", error);
        response.status(500).json({ error: "Could not refresh the bot shop." });
    }
});

router.get("/beta-testers", async (_request, response) => {
    try {
        response.setHeader("Cache-Control", "no-store");
        response.json({ testers: await listBetaTesters() });
    } catch (error) {
        console.error("Failed to load beta testers:", error);
        response.status(500).json({ error: "Could not load beta testers." });
    }
});

router.post("/beta-testers", async (request, response) => {
    const userId = request.body?.userId;
    const note = request.body?.note;
    if (!request.is("application/json") || request.get("X-Requested-With") !== "XMLHttpRequest" ||
        typeof userId !== "string" || !/^\d{15,20}$/.test(userId.trim()) ||
        (note !== undefined && (typeof note !== "string" || Array.from(note).length > 120))) {
        response.status(400).json({ error: "Enter a valid Discord user ID and an optional note of up to 120 characters." });
        return;
    }
    try {
        response.json({ tester: await addBetaTester(userId.trim(), typeof note === "string" ? note.trim() || null : null) });
    } catch (error) {
        console.error("Failed to add beta tester:", error);
        response.status(500).json({ error: "Could not add beta tester." });
    }
});

router.delete("/beta-testers/:userId", async (request, response) => {
    if (request.get("X-Requested-With") !== "XMLHttpRequest" || !/^\d{15,20}$/.test(request.params.userId)) {
        response.status(400).json({ error: "Invalid beta tester." });
        return;
    }
    try {
        if (!await removeBetaTester(request.params.userId)) {
            response.status(404).json({ error: "Beta tester not found." });
            return;
        }
        response.sendStatus(204);
    } catch (error) {
        console.error("Failed to remove beta tester:", error);
        response.status(500).json({ error: "Could not remove beta tester." });
    }
});

router.get("/deletion-requests", async (_request, response) => {
    try {
        response.setHeader("Cache-Control", "no-store");
        response.json({ requests: await listDeletionRequests() });
    } catch (error) {
        console.error("Failed to load deletion requests:", error);
        response.status(500).json({ error: "Could not load deletion requests." });
    }
});

router.post("/deletion-requests/:id", async (request, response) => {
    const { action, message }: Record<string, unknown> = request.body ?? {};
    if (!request.is("application/json") || request.get("X-Requested-With") !== "XMLHttpRequest" ||
        !/^[1-9]\d{0,18}$/.test(request.params.id) || (action !== "approve" && action !== "decline") ||
        (message !== undefined && (typeof message !== "string" || Array.from(message).length > 500))) {
        response.status(400).json({ error: "Invalid review." });
        return;
    }
    try {
        await reviewDeletion(request.params.id, response.locals.userId, action, typeof message === "string" ? message.trim() || null : null);
        response.json({ ok: true });
    } catch (error) {
        if (error instanceof AccountDeletionError) {
            response.status(error.status).json({ error: error.message });
            return;
        }
        console.error("Failed to review deletion request:", error);
        response.status(500).json({ error: "Could not save the review." });
    }
});

router.get("/companions", async (_request, response) => {
    try {
        const editTimes = await getCompanionCatalogEditTimes();
        response.setHeader("Cache-Control", "no-store");
        response.json({
            rarities: Object.values(Rarity),
            bonusTypes,
            foodChainTypes,
            elements: companionElements,
            companions: Object.entries(companions).map(([key, companion]) => ({
                key,
                ...companion,
                lastEditedAt: editTimes.get(key)?.toISOString() ?? null,
                images: {
                    default: companionImageUrl(key) ?? null,
                    male: companionImageUrl(key, "M") ?? null,
                    pregnant: companionImageUrl(key, "F", true) ?? null,
                },
            })),
        });
    } catch (error) {
        console.error("Failed to load companion catalog:", error);
        response.status(500).json({ error: "Could not load the companion catalog." });
    }
});

router.put("/companions/:key", async (request, response) => {
    const key = request.params.key;
    if (!request.is("application/json") || request.get("X-Requested-With") !== "XMLHttpRequest" ||
        !Object.hasOwn(companions, key) || !request.body || typeof request.body !== "object") {
        response.status(400).json({ error: "Invalid companion request." });
        return;
    }
    try {
        const body = request.body as Record<string, unknown>;
        const companion = parseCompanion(body);
        const rawImages = body.images && typeof body.images === "object"
            ? body.images as Record<string, unknown> : {};
        const images = {
            default: parseImage(rawImages.default, "Default"),
            male: parseImage(rawImages.male, "Male"),
            pregnant: parseImage(rawImages.pregnant, "Pregnant"),
        };
        const changes = Object.fromEntries(Object.entries(images).filter(([, image]) => image !== undefined));
        const lastEditedAt = await saveCompanionDefinition(key, companion, changes);
        response.json({ key, ...companion, lastEditedAt: lastEditedAt.toISOString(), images: {
            default: companionImageUrl(key) ?? null,
            male: companionImageUrl(key, "M") ?? null,
            pregnant: companionImageUrl(key, "F", true) ?? null,
        } });
    } catch (error) {
        console.error("Failed to update companion:", error);
        response.status(400).json({ error: error instanceof Error ? error.message : "Could not update companion." });
    }
});

router.get("/", async (_request, response) => {
    try {
        const [enabled, logs, casinoView] = await Promise.all([
            Promise.all(debugTopics.map(topic => isDebugEnabled(topic))),
            getDebugLogs(),
            isCasinoViewEnabled(),
        ]);
        response.json({ settings: Object.fromEntries(debugTopics.map((topic, index) => [topic, enabled[index]])), logs, casinoView });
    } catch (error) {
        console.error("Failed to load developer diagnostics:", error);
        response.status(500).json({ error: "Could not load diagnostics." });
    }
});

router.put("/casino-view", async (request, response) => {
    if (!request.is("application/json") || request.get("X-Requested-With") !== "XMLHttpRequest" ||
        typeof request.body?.enabled !== "boolean") {
        response.status(400).json({ error: "Invalid casino view setting." });
        return;
    }
    try {
        await setCasinoViewEnabled(request.body.enabled);
        response.json({ enabled: request.body.enabled });
    } catch (error) {
        console.error("Failed to update casino view:", error);
        response.status(500).json({ error: "Could not update casino view." });
    }
});

router.put("/settings/:topic", async (request, response) => {
    const topic = debugTopics.find(item => item === request.params.topic);
    if (!request.is("application/json") || request.get("X-Requested-With") !== "XMLHttpRequest" ||
        !topic || typeof request.body?.enabled !== "boolean") {
        response.status(400).json({ error: "Invalid debug setting." });
        return;
    }
    try {
        await setDebugSetting(topic, request.body.enabled);
        response.json({ topic, enabled: request.body.enabled });
    } catch (error) {
        console.error("Failed to update developer diagnostics:", error);
        response.status(500).json({ error: "Could not update diagnostics." });
    }
});

export default router;
