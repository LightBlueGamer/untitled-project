import { Router } from "express";
import { debugTopics, getDebugLogs, isCasinoViewEnabled, isDebugEnabled, setCasinoViewEnabled, setDebugSetting } from "../web/debugSettings.js";
import { refreshBotShop } from "../game/economy/botShop.js";
import { getPool } from "../core/database.js";
import { emptyProfile, houseDebugEstimate, houseGameView, houseLearningTactics, type HouseGame, type PlayerProfile } from "../game/casino/houseLearnsGame.js";
import { houseBotLive, houseBotPondering, houseBotThinking } from "../game/casino/houseLearnsStorage.js";
import { contextualTactics, contextKey, showdownKey, type LearningStreet, type Observation } from "../game/casino/houseLearnsLearning.js";

const router = Router();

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
             WHERE p.id > $2 AND (strpos(lower(p.id), lower($1)) > 0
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
             WHERE p.id=$1`,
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
