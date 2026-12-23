import { Router, type RequestHandler } from "express";
import { getCache } from "../../core/database.js";
import { isBetaTester } from "../../game/players/betaTesters.js";
import { companionImageUrl, companionThumbnailUrl } from "../../resources/companionImages.js";
import {
    PAINIATARO_POWER_CARDS,
    PAINIATARO_MIN_BET,
    PAINIATARO_BOSS_REWARD,
    painiataroBossOffer,
    painiataroDiscardsPerRound,
    choosePainiataroBoss,
    painiataroMaxSelectedCards,
    painiataroMinSelectedCards,
    painiataroTurnsPerRound,
    continuePainiataroRun,
    createPainiataroRun,
    activatePainiataroPower,
    buyPainiataroPower,
    skipPainiataroShop,
    skinPainiataroPower,
    painiataroSkinAvailable,
    painiataroSkinCost,
    preparePainiataroShop,
    painiataroNextQuota,
    painiataroPayout,
    painiataroPowerCost,
    playPainiataroTurn,
    type PainiataroState,
} from "../../game/casino/painiataro.js";
import { lockedPerUser } from "./shared.js";

const router = Router();

// Paniataro

const PAINIATARO_STATE_TTL_SECONDS = 7 * 24 * 60 * 60;
const painiataroKey = (userId: string) => `painiataro:${userId}`;
const painiataroBusy = new Set<string>();

async function loadPainiataro(userId: string): Promise<PainiataroState | null> {
    const raw = await getCache().get(painiataroKey(userId));
    if (!raw) return null;
    const state = JSON.parse(raw) as PainiataroState;
    if (state.phase === "checkpoint" && state.powerOffers === undefined) {
        preparePainiataroShop(state);
        await savePainiataro(userId, state);
    }
    return state;
}

async function savePainiataro(userId: string, state: PainiataroState): Promise<void> {
    await getCache().set(painiataroKey(userId), JSON.stringify(state), {
        EX: PAINIATARO_STATE_TTL_SECONDS,
    });
}

function painiataroView(state: PainiataroState) {
    const powerView = (key: keyof typeof PAINIATARO_POWER_CARDS) => ({
        key, ...PAINIATARO_POWER_CARDS[key], imageUrl: companionImageUrl(key), thumbnailUrl: companionThumbnailUrl(key),
    });
    const rankOrder = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
    const suitOrder = ["♠", "♥", "♦", "♣"];
    const deckCards = [...(state.deckCards ?? [...state.hand, ...state.deck, ...state.discarded])]
        .sort((left, right) =>
            suitOrder.indexOf(left.suit) - suitOrder.indexOf(right.suit)
            || rankOrder.indexOf(right.rank) - rankOrder.indexOf(left.rank));
    return {
        active: state.phase === "playing"
            || state.phase === "round-cleared"
            || state.phase === "checkpoint"
            || state.phase === "boss-select",
        status: state.phase,
        bet: state.bet,
        round: state.round,
        quota: state.quota,
        nextQuota: painiataroNextQuota(state),
        quotaMultiplier: state.quotaMultiplier,
        prizeMultiplier: state.prizeMultiplier,
        payout: painiataroPayout(state),
        roundScore: state.roundScore,
        turnsUsed: state.turnsUsed,
        discardsUsed: state.discardsUsed ?? 0,
        discardsRemaining: Math.max(
            0,
            painiataroDiscardsPerRound(state) - (state.discardsUsed ?? 0),
        ),
        handsRemaining: Math.max(0, painiataroTurnsPerRound(state) - state.turnsUsed),
        maxSelectedCards: painiataroMaxSelectedCards(state),
        minSelectedCards: painiataroMinSelectedCards(state),
        boss: state.boss ? {
            ...state.boss,
            difficulty: state.boss.difficulty ?? "Legacy",
            reward: state.boss.reward ?? PAINIATARO_BOSS_REWARD,
        } : null,
        bossOffers: (state.bossOffers ?? []).map(painiataroBossOffer),
        pelts: (state.pelts ?? []).map(key => {
            const peltCount = (state.pelts ?? []).filter(pelt => pelt === key).length;
            const peltUsesThisRound = state.peltUsedRound === state.round ? state.peltUsesUsed ?? 0 : 0;
            const ownedPower = state.powers?.some(power => power.key === key) ?? false;
            const rippleActive = (state.powers ?? []).some(power =>
                power.key === "rippletail" && power.rippleRound !== undefined)
                || state.peltRippleUsed;
            const available = !ownedPower && state.phase === "playing" && (
                key === "sootsqueak" ? peltUsesThisRound < peltCount
                    : key === "rippletail" && !rippleActive
            );
            return { ...powerView(key), available };
        }),
        peltUsed: state.peltUsed ?? false,
        skinAvailable: painiataroSkinAvailable(state),
        skinCost: painiataroSkinCost(state),
        hand: state.hand,
        deckCards,
        discarded: state.discarded.length,
        deckRemaining: state.deck.length,
        lastAction: state.lastAction,
        lastScore: state.lastScore,
        lastCards: state.lastCards,
        powers: (state.powers ?? []).map(power => {
            const peltCount = (state.pelts ?? []).filter(key => key === power.key).length;
            const peltUsesThisRound = state.peltUsedRound === state.round ? state.peltUsesUsed ?? 0 : 0;
            const available = state.phase === "playing" && (
                power.key === "sootsqueak"
                    ? power.usedRound !== state.round || peltUsesThisRound < peltCount
                    : power.key === "rippletail" && power.rippleRound === undefined
            );
            const cooldownRounds = power.key === "sootsqueak" && power.usedRound === state.round
                && peltUsesThisRound >= peltCount
                ? 1
                : power.key === "rippletail" && power.rippleRound !== undefined
                    ? Math.max(0, 3 - (state.round - power.rippleRound))
                    : 0;
            return { ...powerView(power.key), available, cooldownRounds };
        }),
        powerOffers: (state.powerOffers ?? []).map(key => ({
            ...powerView(key), cost: painiataroPowerCost(state, key),
        })),
        shopResolved: state.shopResolved ?? false,
        balance: state.betaBalance,
    };
}

const painiataroLocked = (handler: RequestHandler) =>
    lockedPerUser(painiataroBusy, "Please wait for your previous move to finish", handler);

router.use("/painiataro", (request, response, next) => {
    const userId: string = response.locals.userId;
    if (request.get("X-Beta-Mode") !== "1") {
        response.status(404).json({ error: "Paniataro is currently available in beta only" });
        return;
    }
    void isBetaTester(userId).then((betaTester) => {
        if (!betaTester) {
            response.status(403).json({ error: "Beta tester access required" });
            return;
        }
        next();
    }).catch(next);
});

router.get("/painiataro", painiataroLocked(async (_request, response) => {
    const userId: string = response.locals.userId;
    const state = await loadPainiataro(userId);
    response.json(state
        ? painiataroView(state)
        : { active: false });
}));

router.post("/painiataro/start", painiataroLocked(async (request, response) => {
    const userId: string = response.locals.userId;
    const bet: unknown = request.body?.bet;
    if (
        typeof bet !== "number" ||
        !Number.isSafeInteger(bet) ||
        bet < PAINIATARO_MIN_BET
    ) {
        response.status(400).json({
            error: `Bet must be a whole number of at least ${PAINIATARO_MIN_BET}`,
        });
        return;
    }
    if (await loadPainiataro(userId)) {
        response.status(409).json({ error: "Finish your current run first" });
        return;
    }

    const availableBalance: unknown = request.body?.balance;
    if (
        typeof availableBalance !== "number"
        || !Number.isSafeInteger(availableBalance)
        || availableBalance < bet
    ) {
        response.status(400).json({ error: "Invalid beta balance" });
        return;
    }
    const state = createPainiataroRun(bet, availableBalance - bet);
    await savePainiataro(userId, state);
    response.json(painiataroView(state));
}));

router.post("/painiataro/action", painiataroLocked(async (request, response) => {
    const userId: string = response.locals.userId;
    const state = await loadPainiataro(userId);
    if (!state) {
        response.status(404).json({ error: "No active run" });
        return;
    }
    const action: unknown = request.body?.action;
    if (action !== "score" && action !== "discard") {
        response.status(400).json({ error: "Invalid action" });
        return;
    }

    try {
        playPainiataroTurn(state, action, request.body?.cardIds);
    } catch (error) {
        response.status(400).json({
            error: error instanceof Error ? error.message : "Invalid move",
        });
        return;
    }

    if (state.phase === "lost") {
        await getCache().del(painiataroKey(userId));
    } else {
        await savePainiataro(userId, state);
    }
    response.json(painiataroView(state));
}));

router.post("/painiataro/continue", painiataroLocked(async (_request, response) => {
    const userId: string = response.locals.userId;
    const state = await loadPainiataro(userId);
    if (!state) {
        response.status(404).json({ error: "No active run" });
        return;
    }
    if (state.phase !== "checkpoint" && state.phase !== "round-cleared") {
        response.status(400).json({ error: "You have not cleared the current quota" });
        return;
    }
    try {
        continuePainiataroRun(state);
    } catch (error) {
        response.status(400).json({ error: error instanceof Error ? error.message : "Cannot continue" });
        return;
    }
    await savePainiataro(userId, state);
    response.json(painiataroView(state));
}));

router.post("/painiataro/boss", painiataroLocked(async (request, response) => {
    const userId: string = response.locals.userId;
    const state = await loadPainiataro(userId);
    if (!state) {
        response.status(404).json({ error: "No active run" });
        return;
    }
    try {
        choosePainiataroBoss(state, request.body?.kind);
    } catch (error) {
        response.status(400).json({ error: error instanceof Error ? error.message : "Invalid boss choice" });
        return;
    }
    await savePainiataro(userId, state);
    response.json(painiataroView(state));
}));

router.post("/painiataro/power", painiataroLocked(async (request, response) => {
    const userId: string = response.locals.userId;
    const state = await loadPainiataro(userId);
    if (!state) {
        response.status(404).json({ error: "No active run" });
        return;
    }
    try {
        activatePainiataroPower(state, request.body?.key, request.body?.cardIds);
    } catch (error) {
        response.status(400).json({ error: error instanceof Error ? error.message : "Invalid power card activation" });
        return;
    }
    await savePainiataro(userId, state);
    response.json(painiataroView(state));
}));

router.post("/painiataro/shop", painiataroLocked(async (request, response) => {
    const userId: string = response.locals.userId;
    const state = await loadPainiataro(userId);
    if (!state) {
        response.status(404).json({ error: "No active run" });
        return;
    }
    try {
        if (request.body?.action === "buy") buyPainiataroPower(state, request.body?.key, request.body?.replaceSlot);
        else if (request.body?.action === "skin") skinPainiataroPower(state, request.body?.key);
        else if (request.body?.action === "skip") skipPainiataroShop(state);
        else throw new Error("Invalid shop action");
    } catch (error) {
        response.status(400).json({ error: error instanceof Error ? error.message : "Invalid shop choice" });
        return;
    }
    await savePainiataro(userId, state);
    response.json(painiataroView(state));
}));

router.post("/painiataro/cash-out", painiataroLocked(async (_request, response) => {
    const userId: string = response.locals.userId;
    const state = await loadPainiataro(userId);
    if (!state) {
        response.status(404).json({ error: "No active run" });
        return;
    }
    if (state.phase !== "checkpoint") {
        response.status(400).json({ error: "You can only cash out at a checkpoint" });
        return;
    }
    const payout = painiataroPayout(state);
    if (!Number.isSafeInteger(payout)) {
        response.status(400).json({ error: "This payout is too large to settle safely" });
        return;
    }
    state.phase = "cashed-out";
    state.betaBalance += payout;
    await getCache().del(painiataroKey(userId));
    response.json(painiataroView(state));
}));

router.post("/painiataro/quit", painiataroLocked(async (_request, response) => {
    const userId: string = response.locals.userId;
    const state = await loadPainiataro(userId);
    if (!state) {
        response.status(404).json({ error: "No active run" });
        return;
    }
    if (state.phase !== "playing"
        && state.phase !== "round-cleared"
        && state.phase !== "checkpoint") {
        response.status(400).json({ error: "This run has already ended" });
        return;
    }
    state.phase = "forfeited";
    await getCache().del(painiataroKey(userId));
    response.json({
        ...painiataroView(state),
        payout: 0,
        hand: [],
        lastAction: undefined,
        lastScore: undefined,
    });
}));

export default router;
