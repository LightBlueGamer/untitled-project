import { randomInt } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { getCache } from "../../core/database.js";
import Player from "../../classes/Player.js";
import { isCasinoViewEnabled } from "../../web/debugSettings.js";
import { blackjackAdvice, blackjackHandValue } from "../../game/casino/blackjackAdvice.js";
import { adjustBalance, applyHousePayoutBonus, currentBalance, lockedPerUser, recordBets } from "./shared.js";

const router = Router();

// Blackjack

const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
const SUITS = ["♠", "♥", "♦", "♣"];
const BLACKJACK_STATE_TTL_SECONDS = 60 * 60;

type Card = { rank: string; suit: string };
type Outcome = "blackjack" | "win" | "push" | "lose" | "bust";

interface BlackjackState {
    bet: number;
    player: Card[];
    dealer: Card[];
    casinoPayoutMultiplier?: number;
    nextCard?: Card;
}

const blackjackKey = (userId: string) => `blackjack:${userId}`;

function drawCard(): Card {
    return { rank: RANKS[randomInt(RANKS.length)], suit: SUITS[randomInt(SUITS.length)] };
}

function takeBlackjackCard(state: BlackjackState): Card {
    const card = state.nextCard ?? drawCard();
    delete state.nextCard;
    return card;
}

const handValue = blackjackHandValue;

const isBlackjack = (cards: Card[]) => cards.length === 2 && handValue(cards) === 21;

async function loadBlackjack(userId: string): Promise<BlackjackState | null> {
    const raw = await getCache().get(blackjackKey(userId));
    return raw ? (JSON.parse(raw) as BlackjackState) : null;
}

// Atomically loads and removes the hand, so only one request can ever settle it.
async function claimBlackjack(userId: string): Promise<BlackjackState | null> {
    const raw = await getCache().getDel(blackjackKey(userId));
    return raw ? (JSON.parse(raw) as BlackjackState) : null;
}

// NX: only if no hand is stored. XX: only if a hand is still stored. Returns whether it was written.
async function saveBlackjack(userId: string, state: BlackjackState, mode?: "NX" | "XX"): Promise<boolean> {
    const written = await getCache().set(blackjackKey(userId), JSON.stringify(state), {
        EX: BLACKJACK_STATE_TTL_SECONDS,
        ...(mode === "NX" ? { NX: true } : mode === "XX" ? { XX: true } : {}),
    });
    return written !== null;
}

function blackjackView(state: BlackjackState, balance: number, outcome?: Outcome, payout = 0, developer = false) {
    const finished = outcome !== undefined;
    return {
        active: !finished,
        bet: state.bet,
        player: state.player,
        playerTotal: handValue(state.player),
        dealer: finished || developer ? state.dealer : [state.dealer[0]],
        dealerTotal: finished || developer ? handValue(state.dealer) : handValue([state.dealer[0]]),
        dealerHidden: !finished && !developer,
        canDouble: !finished && state.player.length === 2,
        outcome,
        payout,
        casinoPayoutMultiplier: state.casinoPayoutMultiplier ?? 1,
        balance,
        ...(!finished && developer && state.nextCard ? {
            nextCard: state.nextCard,
            advice: blackjackAdvice({
                player: state.player, dealer: state.dealer, nextCard: state.nextCard,
                bet: state.bet, balance, payoutMultiplier: state.casinoPayoutMultiplier ?? 1,
            }),
        } : {}),
    };
}

// Dealer stands on all 17s. Pays 3:2 for blackjack, 1:1 for wins, and returns the bet on a push.
async function settleBlackjack(userId: string, state: BlackjackState, busted: boolean, username?: string) {
    let outcome: Outcome;
    let payout: number;

    if (busted) {
        outcome = "bust";
        payout = 0;
    } else {
        const playerBlackjack = isBlackjack(state.player);
        const dealerBlackjack = isBlackjack(state.dealer);

        if (!playerBlackjack) {
            while (handValue(state.dealer) < 17) {
                state.dealer.push(takeBlackjackCard(state));
            }
        }

        const player = handValue(state.player);
        const dealer = handValue(state.dealer);

        if (playerBlackjack && dealerBlackjack) {
            outcome = "push";
            payout = state.bet;
        } else if (playerBlackjack) {
            outcome = "blackjack";
            payout = Math.floor(state.bet * 2.5);
        } else if (dealerBlackjack || (dealer <= 21 && dealer > player)) {
            outcome = "lose";
            payout = 0;
        } else if (dealer > 21 || player > dealer) {
            outcome = "win";
            payout = state.bet * 2;
        } else {
            outcome = "push";
            payout = state.bet;
        }
    }

    payout = applyHousePayoutBonus(payout, state.bet, state.casinoPayoutMultiplier ?? 1);

    // The caller has already claimed the hand (or never stored it), so it cannot be settled twice.
    await recordBets(userId, "blackjack", [{ bet: state.bet, payout }], username);
    const balance =
        payout > 0
            ? ((await adjustBalance(userId, payout, 0)) ?? (await currentBalance(userId)))
            : await currentBalance(userId);
    return blackjackView(state, balance, outcome, payout);
}

const blackjackBusy = new Set<string>();
const blackjackLocked = (handler: RequestHandler) => lockedPerUser(blackjackBusy, "Please wait a moment", handler);

router.use("/blackjack", async (_request, response, next) => {
    try {
        response.locals.casinoView = response.locals.isDeveloper && await isCasinoViewEnabled();
        next();
    } catch (error) {
        next(error);
    }
});

router.get("/blackjack", blackjackLocked(async (_request, response) => {
    const userId: string = response.locals.userId;
    const state = await loadBlackjack(userId);
    if (!state) {
        response.json({ active: false, balance: await currentBalance(userId) });
        return;
    }
    if (response.locals.casinoView && !state.nextCard) {
        state.nextCard = drawCard();
        // XX: never bring back a hand that another request has just settled.
        await saveBlackjack(userId, state, "XX");
    }
    response.json(blackjackView(state, await currentBalance(userId), undefined, 0, response.locals.casinoView));
}));

router.post("/blackjack/start", blackjackLocked(async (request, response) => {
    const userId: string = response.locals.userId;
    const bet: unknown = request.body?.bet;
    if (typeof bet !== "number" || !Number.isSafeInteger(bet) || bet < 1) {
        response.status(400).json({ error: "Bet must be a whole number of at least 1" });
        return;
    }
    if (await loadBlackjack(userId)) {
        response.status(409).json({ error: "Finish your current hand first" });
        return;
    }

    const player = await Player.findById(userId);
    if (!player) {
        response.status(404).json({ error: "Player not found" });
        return;
    }
    if (!Number.isSafeInteger(Math.floor(bet * 2.5 * player.casinoPayoutMultiplier))) {
        response.status(400).json({ error: "Potential payout is too large" });
        return;
    }

    const balance = await adjustBalance(userId, -bet, bet);
    if (balance === null) {
        const exists = await Player.exists(userId);
        response
            .status(exists ? 400 : 404)
            .json({ error: exists ? "Insufficient balance" : "Player not found" });
        return;
    }

    const state: BlackjackState = {
        bet,
        player: [drawCard(), drawCard()],
        dealer: [drawCard(), drawCard()],
        casinoPayoutMultiplier: player.casinoPayoutMultiplier,
    };

    try {
        if (handValue(state.player) === 21 || isBlackjack(state.dealer)) {
            response.json(await settleBlackjack(userId, state, false, response.locals.username));
            return;
        }
        if (response.locals.casinoView) state.nextCard = drawCard();
        if (!await saveBlackjack(userId, state, "NX")) {
            // Another start stored a hand after our check: keep that one and refund this bet.
            await adjustBalance(userId, bet, 0);
            response.status(409).json({ error: "Finish your current hand first" });
            return;
        }
    } catch (error) {
        await adjustBalance(userId, bet, 0);
        throw error;
    }
    response.json(blackjackView(state, balance, undefined, 0, response.locals.casinoView));
}));

router.post("/blackjack/action", blackjackLocked(async (request, response) => {
    const userId: string = response.locals.userId;
    const action: unknown = request.body?.action;
    if (action !== "hit" && action !== "stand" && action !== "double") {
        response.status(400).json({ error: "Invalid action" });
        return;
    }

    // Claiming removes the hand, so a concurrent request finds nothing and cannot settle it again.
    const state = await claimBlackjack(userId);
    if (!state) {
        response.status(404).json({ error: "No active hand" });
        return;
    }
    const claimed = structuredClone(state);
    let balanceChanged = false;
    // Puts the unchanged hand back when an action is rejected before any money moved.
    const restore = () => saveBlackjack(userId, claimed, "NX");

    try {
        if (action === "double") {
            if (state.player.length !== 2) {
                await restore();
                response.status(400).json({ error: "You can only double on your first move" });
                return;
            }
            if (!Number.isSafeInteger(Math.floor(state.bet * 2 * 2.5 * (state.casinoPayoutMultiplier ?? 1)))) {
                await restore();
                response.status(400).json({ error: "Potential payout is too large" });
                return;
            }
            const balance = await adjustBalance(userId, -state.bet, state.bet);
            if (balance === null) {
                await restore();
                response.status(400).json({ error: "Insufficient balance to double" });
                return;
            }
            balanceChanged = true;
            state.bet *= 2;
            state.player.push(takeBlackjackCard(state));
            response.json(await settleBlackjack(userId, state, handValue(state.player) > 21, response.locals.username));
            return;
        }

        if (action === "hit") {
            state.player.push(takeBlackjackCard(state));
            const total = handValue(state.player);
            if (total > 21) {
                balanceChanged = true;
                response.json(await settleBlackjack(userId, state, true, response.locals.username));
                return;
            }
            if (total === 21) {
                balanceChanged = true;
                response.json(await settleBlackjack(userId, state, false, response.locals.username));
                return;
            }
            if (response.locals.casinoView) state.nextCard = drawCard();
            await saveBlackjack(userId, state, "NX");
            response.json(blackjackView(state, await currentBalance(userId), undefined, 0, response.locals.casinoView));
            return;
        }

        balanceChanged = true;
        response.json(await settleBlackjack(userId, state, false, response.locals.username));
    } catch (error) {
        // Before any balance change the hand can safely be put back; after one it must stay settled.
        if (!balanceChanged) await restore().catch(restoreError => console.error("Failed to restore blackjack hand:", restoreError));
        throw error;
    }
}));

export default router;
