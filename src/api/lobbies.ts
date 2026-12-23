import { Router } from "express";
import { randomInt } from "node:crypto";
import { getPool } from "../core/database.js";
import Player from "../classes/Player.js";
import { isCasinoViewEnabled } from "../web/debugSettings.js";
import { applyHousePayoutBonus } from "./casino/shared.js";
import { POKER_BOT_STYLES } from "../game/casino/pokerBot.js";
import {
    addBot,
    BILLS_MAX_PLAYERS,
    BILLS_MIN_PLAYERS,
    BILLS_PER_PLAYER,
    entryCost,
    lobbies,
    type Lobby,
    MAX_LOBBIES,
    type Member,
    newLobby,
    newMember,
    POKER_MAX_PLAYERS,
    POKER_MIN_BUY_IN,
    POKER_MIN_PLAYERS,
    userLobby,
} from "./lobbies/model.js";
import { chargeEntry, persist, refundEntry } from "./lobbies/money.js";
import { billsRoll, startBills } from "./lobbies/bills.js";
import { pokerAct, startHand } from "./lobbies/poker.js";
import { leaveLobby } from "./lobbies/play.js";
import { summary, view } from "./lobbies/views.js";

export { restoreLobbies } from "./lobbies/money.js";
export { startLobbyLoop, stopLobbyLoop } from "./lobbies/play.js";

const busyUsers = new Set<string>();

const lobbiesRouter = Router();

lobbiesRouter.use(async (_request, response, next) => {
    try {
        response.locals.casinoView = response.locals.isDeveloper && await isCasinoViewEnabled();
        next();
    } catch (error) {
        next(error);
    }
});

// Save right after any state-changing request has been answered.
lobbiesRouter.use((request, response, next) => {
    if (request.method !== "GET") {
        response.on("finish", () => void persist());
    }
    next();
});

async function playerName(userId: string): Promise<string> {
    const result = await getPool().query<{ name: string | null }>(
        `SELECT data->>'name' AS name FROM players WHERE id = $1`,
        [userId],
    );
    return result.rows[0]?.name || "Player";
}

function isWholeNumber(value: unknown, min: number): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= min;
}

lobbiesRouter.get("/", (request, response) => {
    const game = request.query.game;
    const list = [...lobbies.values()]
        .filter((lobby) => lobby.status !== "finished" && !lobby.solo)
        .filter((lobby) => game === undefined || lobby.game === game)
        .map(summary)
        .sort((a, b) => Number(b.joinable) - Number(a.joinable));
    response.json({ lobbies: list });
});

lobbiesRouter.get("/mine", (_request, response) => {
    const userId: string = response.locals.userId;
    const lobby = lobbies.get(userLobby.get(userId) ?? "");
    const member = lobby?.members.find((m) => m.id === userId);
    if (!lobby || !member) {
        response.json({ lobby: null });
        return;
    }
    member.lastSeen = Date.now();
    response.json({ lobby: view(lobby, userId, response.locals.casinoView) });
});

lobbiesRouter.post("/", async (request, response) => {
    const userId: string = response.locals.userId;
    const { game, bet, maxPlayers, bots }: Record<string, unknown> = request.body ?? {};
    const botCount = game === "poker" && typeof bots === "number" ? Math.floor(bots) : 0;

    if (game !== "bills" && game !== "poker") {
        response.status(400).json({ error: "Unknown game" });
        return;
    }
    const minPlayers = game === "bills" ? BILLS_MIN_PLAYERS : POKER_MIN_PLAYERS;
    const maxAllowed = game === "bills" ? BILLS_MAX_PLAYERS : POKER_MAX_PLAYERS;
    if (!isWholeNumber(bet, game === "poker" ? POKER_MIN_BUY_IN : 1)) {
        response.status(400).json({
            error:
                game === "poker"
                    ? `Buy-in must be a whole number of at least ${POKER_MIN_BUY_IN}`
                    : "Bet must be a whole number of at least 1",
        });
        return;
    }
    if (
        !isWholeNumber(maxPlayers, minPlayers) ||
        maxPlayers > maxAllowed
    ) {
        response
            .status(400)
            .json({ error: `Players must be between ${minPlayers} and ${maxAllowed}` });
        return;
    }
    if (botCount < 0 || botCount > maxPlayers - 1 || (botCount > 0 && botCount !== maxPlayers - 1)) {
        response.status(400).json({ error: "Invalid number of bots" });
        return;
    }
    const cost = game === "bills" ? bet * BILLS_PER_PLAYER : bet;
    if (!Number.isSafeInteger(cost)) {
        response.status(400).json({ error: "Bet is too large" });
        return;
    }
    if (userLobby.has(userId) || busyUsers.has(userId)) {
        response.status(400).json({ error: "You are already in a lobby" });
        return;
    }
    if (lobbies.size >= MAX_LOBBIES) {
        response.status(400).json({ error: "Too many open lobbies" });
        return;
    }

    busyUsers.add(userId);
    try {
        const name = await playerName(userId);
        const player = botCount > 0 ? await Player.findById(userId) : null;
        if (botCount > 0 && !player) {
            response.status(404).json({ error: "Player not found" });
            return;
        }
        const casinoPayoutMultiplier = player?.casinoPayoutMultiplier ?? 1;
        if (botCount > 0 && !Number.isSafeInteger(
            applyHousePayoutBonus(cost * maxPlayers, cost, casinoPayoutMultiplier),
        )) {
            response.status(400).json({ error: "Potential payout is too large" });
            return;
        }
        let botNames: string[] = [];
        if (botCount > 0) {
            const result = await getPool().query<{ name: string }>(
                `SELECT name FROM (
                     SELECT DISTINCT ON (lower(btrim(data->>'name'))) btrim(data->>'name') AS name
                     FROM players
                     WHERE id <> $1 AND btrim(COALESCE(data->>'name', '')) <> ''
                       AND lower(btrim(data->>'name')) <> lower(btrim($3::text))
                     ORDER BY lower(btrim(data->>'name')), btrim(data->>'name')
                 ) names
                 ORDER BY random()
                 LIMIT $2`,
                [userId, botCount, name],
            );
            botNames = result.rows.map(row => row.name);
        }
        const member = newMember(userId, name);
        member.username = response.locals.username;
        if (game === "poker") {
            member.chips = cost;
            member.invested = cost;
        }
        const lobby = newLobby(game, member, bet, maxPlayers);
        const balance = await chargeEntry(userId, lobby.id, cost);
        if (balance === null) {
            response.status(400).json({ error: "Insufficient balance" });
            return;
        }
        const styleOffset = botCount > 0 ? randomInt(POKER_BOT_STYLES.length) : 0;
        for (let i = 0; i < botCount; i++) {
            addBot(lobby, POKER_BOT_STYLES[(styleOffset + i) % POKER_BOT_STYLES.length], (i - 2) * 0.03, botNames[i]);
        }
        lobbies.set(lobby.id, lobby);
        userLobby.set(userId, lobby.id);
        if (botCount > 0) {
            lobby.solo = true;
            lobby.casinoPayoutMultiplier = casinoPayoutMultiplier;
            startHand(lobby);
        }
        await persist();
        response.json({ lobby: view(lobby, userId, response.locals.casinoView), balance });
    } finally {
        busyUsers.delete(userId);
    }
});

lobbiesRouter.post("/:id/join", async (request, response) => {
    const userId: string = response.locals.userId;
    const lobby = lobbies.get(String(request.params.id));
    if (!lobby) {
        response.status(404).json({ error: "Lobby not found" });
        return;
    }
    if (userLobby.has(userId) || busyUsers.has(userId)) {
        response.status(400).json({ error: "You are already in a lobby" });
        return;
    }
    const open = () =>
        lobbies.get(lobby.id) === lobby &&
        summary(lobby).joinable &&
        !lobby.members.some((member) => member.id === userId);
    if (!open()) {
        response.status(400).json({ error: "This lobby can't be joined right now" });
        return;
    }

    busyUsers.add(userId);
    try {
        const cost = entryCost(lobby);
        const name = await playerName(userId);
        const balance = await chargeEntry(userId, lobby.id, cost);
        if (balance === null) {
            response.status(400).json({ error: "Insufficient balance" });
            return;
        }
        if (!open()) {
            await refundEntry(userId, lobby.id, cost);
            response.status(400).json({ error: "This lobby can't be joined right now" });
            return;
        }
        const member = newMember(userId, name);
        member.username = response.locals.username;
        if (lobby.game === "poker") {
            member.chips = cost;
            member.invested = cost;
        }
        lobby.members.push(member);
        userLobby.set(userId, lobby.id);
        await persist();
        response.json({ lobby: view(lobby, userId, response.locals.casinoView), balance });
    } finally {
        busyUsers.delete(userId);
    }
});

function memberLobby(
    request: { params: { id?: string | string[] } },
    userId: string,
): { lobby: Lobby; member: Member } | null {
    const lobby = lobbies.get(String(request.params.id));
    const member = lobby?.members.find((m) => m.id === userId);
    return lobby && member ? { lobby, member } : null;
}

lobbiesRouter.get("/:id", (request, response) => {
    const userId: string = response.locals.userId;
    const found = memberLobby(request, userId);
    if (!found) {
        response.status(404).json({ error: "Lobby not found" });
        return;
    }
    found.member.lastSeen = Date.now();
    response.json({ lobby: view(found.lobby, userId, response.locals.casinoView) });
});

lobbiesRouter.post("/:id/leave", (request, response) => {
    const userId: string = response.locals.userId;
    const found = memberLobby(request, userId);
    if (!found) {
        response.json({ ok: true });
        return;
    }
    leaveLobby(found.lobby, found.member);
    response.json({ ok: true });
});

lobbiesRouter.post("/:id/start", (request, response) => {
    const userId: string = response.locals.userId;
    const found = memberLobby(request, userId);
    if (!found) {
        response.status(404).json({ error: "Lobby not found" });
        return;
    }
    const { lobby } = found;
    if (lobby.hostId !== userId) {
        response.status(403).json({ error: "Only the host can start the game" });
        return;
    }
    if (lobby.status !== "waiting") {
        response.status(400).json({ error: "The game has already started" });
        return;
    }
    const minimum = lobby.game === "bills" ? BILLS_MIN_PLAYERS : POKER_MIN_PLAYERS;
    if (lobby.members.length < minimum) {
        response.status(400).json({ error: `Need at least ${minimum} players` });
        return;
    }
    if (lobby.game === "bills") {
        startBills(lobby);
    } else {
        startHand(lobby);
    }
    response.json({ lobby: view(lobby, userId, response.locals.casinoView) });
});

lobbiesRouter.post("/:id/action", (request, response) => {
    const userId: string = response.locals.userId;
    const found = memberLobby(request, userId);
    if (!found) {
        response.status(404).json({ error: "Lobby not found" });
        return;
    }
    const { lobby, member } = found;
    const { action, to }: Record<string, unknown> = request.body ?? {};
    found.member.lastSeen = Date.now();

    if (lobby.game === "bills") {
        if (
            action !== "roll" ||
            lobby.status !== "playing" ||
            lobby.members[lobby.bills.turn] !== member
        ) {
            response.status(400).json({ error: "It isn't your turn" });
            return;
        }
        member.auto = false;
        billsRoll(lobby);
    } else {
        if (!lobby.poker.active || lobby.members[lobby.poker.turn] !== member) {
            response.status(400).json({ error: "It isn't your turn" });
            return;
        }
        const error = pokerAct(lobby, member, String(action), to);
        if (error) {
            response.status(400).json({ error });
            return;
        }
    }
    response.json({ lobby: view(lobby, userId, response.locals.casinoView) });
});

export default lobbiesRouter;
