import { randomInt } from "node:crypto";
import { Router, type RequestHandler } from "express";
import type { PoolClient } from "pg";
import { isDeveloper, loadSession } from "../web/auth.js";
import { getCache, getPool } from "../core/database.js";
import Player from "../classes/Player.js";
import lobbiesRouter from "./lobbies.js";
import { debugLog, isCasinoViewEnabled } from "../web/debugSettings.js";
import { blackjackAdvice, blackjackHandValue } from "../game/casino/blackjackAdvice.js";
import houseLearnsRouter from "./houseLearns.js";
import { isBetaTester } from "../game/players/betaTesters.js";
import { companionImageUrl, companionThumbnailUrl } from "../resources/companionImages.js";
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
} from "../game/casino/painiataro.js";

const PLINKO_MIN_ROWS = 8;
const PLINKO_MAX_ROWS = 16;
const PLINKO_MAX_BALLS = 50;
const PLINKO_TARGET_RETURN = 1.0;

// max is the payout of the outermost slots; exponent controls how steeply payouts grow towards the edges.
const PLINKO_RISKS = {
    low: { max: 5, exponent: 6 },
    medium: { max: 10, exponent: 5 },
    high: { max: 20, exponent: 4 },
} as const;

type PlinkoRisk = keyof typeof PLINKO_RISKS;

function isRisk(value: unknown): value is PlinkoRisk {
    return typeof value === "string" && value in PLINKO_RISKS;
}

function isRows(value: unknown): value is number {
    return (
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= PLINKO_MIN_ROWS &&
        value <= PLINKO_MAX_ROWS
    );
}

function binomial(rows: number, slot: number): number {
    let result = 1;
    for (let i = 1; i <= slot; i++) {
        result = (result * (rows - slot + i)) / i;
    }
    return result;
}

// Scales the payouts so the expected return is the target, then rounds down so the house edge never shrinks.
export function plinkoMultipliers(rows: number, risk: PlinkoRisk, casinoPayoutMultiplier = 1): number[] {
    const { exponent } = PLINKO_RISKS[risk];
    // The top payout grows linearly from 25% of the risk's max at the fewest rows to 100% at the most rows.
    const rowFactor =
        0.25 +
        (0.75 * (rows - PLINKO_MIN_ROWS)) / (PLINKO_MAX_ROWS - PLINKO_MIN_ROWS);
    const max = PLINKO_RISKS[risk].max * rowFactor;
    const centre = rows / 2;
    const shape = Array.from({ length: rows + 1 }, (_, slot) =>
        Math.pow(Math.abs(slot - centre) / centre, exponent),
    );
    const total = 2 ** rows;
    const expectedShape = shape.reduce(
        (sum, value, slot) => sum + (value * binomial(rows, slot)) / total,
        0,
    );
    // Solve floor + scale = max and floor + scale * expectedShape = target return.
    const scale = (max - PLINKO_TARGET_RETURN) / (1 - expectedShape);
    const floor = max - scale;

    return shape.map((value) => {
        const baseMultiplier = floor + scale * value;
        const adjustedMultiplier = baseMultiplier > 1
            ? 1 + (baseMultiplier - 1) * casinoPayoutMultiplier
            : baseMultiplier;
        return Math.floor(adjustedMultiplier * 100) / 100;
    });
}

export function applyHousePayoutBonus(payout: number, bet: number, multiplier: number): number {
    return payout > bet ? bet + Math.floor((payout - bet) * multiplier) : payout;
}

const casinoRouter = Router();

const requireSession: RequestHandler = async (request, response, next) => {
    try {
        const user = await loadSession(request.headers.cookie);
        if (!user) {
            response.status(401).json({ error: "Login required" });
            return;
        }
        response.locals.userId = user.id;
        response.locals.username = user.username;
        response.locals.isDeveloper = isDeveloper(user);
        response.setHeader("Cache-Control", "no-store");
        next();
    } catch (error) {
        next(error);
    }
};

casinoRouter.use(requireSession);
casinoRouter.use("/lobbies", lobbiesRouter);
casinoRouter.use("/house-learns", houseLearnsRouter);

// Stats must never break a game, so failures are only logged.
export async function recordBets(
    userId: string,
    game: "plinko" | "blackjack" | "bills" | "poker" | "painiataro",
    rounds: { bet: number; payout: number }[],
    username?: string,
): Promise<void> {
    debugLog("gambling", "global", `Player ${userId}, ${game}: ${rounds.length} round(s), wager ${rounds.reduce((sum, round) => sum + round.bet, 0)}, payout ${rounds.reduce((sum, round) => sum + round.payout, 0)}`,
        { userId, username, guild: "Website", channel: "Casino" });
    try {
        await getPool().query(
            `INSERT INTO casino_bets (user_id, game, bet, payout)
             SELECT $1, $2, bet, payout
             FROM unnest($3::bigint[], $4::bigint[]) AS t(bet, payout)`,
            [userId, game, rounds.map((r) => r.bet), rounds.map((r) => r.payout)],
        );
    } catch (error) {
        console.error("Failed to record casino bets:", error);
    }
}

casinoRouter.get("/stats", async (request, response) => {
    const sort = request.query.sort === "wagered" ? "wagered" : "net";
    const pool = getPool();

    const [house, leaders, biggest] = await Promise.all([
        pool.query<{ wagered: string; paid: string; rounds: string }>(
            `SELECT COALESCE(SUM(bet), 0) AS wagered,
                    COALESCE(SUM(payout), 0) AS paid,
                    COUNT(*) AS rounds
             FROM casino_bets`,
        ),
        pool.query(
            `SELECT b.user_id AS id,
                    COALESCE(p.data->>'name', b.user_id) AS name,
                    SUM(b.bet) AS wagered,
                    SUM(b.payout) - SUM(b.bet) AS net,
                    COUNT(*) AS rounds
             FROM casino_bets b
             LEFT JOIN players p ON p.id = b.user_id
             GROUP BY b.user_id, p.data->>'name'
             ORDER BY ${sort === "wagered" ? "wagered" : "net"} DESC
             LIMIT 10`,
        ),
        pool.query(
            `SELECT * FROM (
                 SELECT DISTINCT ON (b.user_id)
                        COALESCE(p.data->>'name', b.user_id) AS name,
                        b.game, b.bet, b.payout, b.created_at
                 FROM casino_bets b
                 LEFT JOIN players p ON p.id = b.user_id
                 WHERE b.payout > b.bet
                 ORDER BY b.user_id, b.payout - b.bet DESC, b.payout::numeric / b.bet DESC
             ) best
             ORDER BY payout - bet DESC, payout::numeric / bet DESC
             LIMIT 10`,
        ),
    ]);

    const wagered = Number(house.rows[0].wagered);
    const paid = Number(house.rows[0].paid);
    response.json({
        sort,
        house: {
            wagered,
            paidOut: paid,
            net: wagered - paid,
            rounds: Number(house.rows[0].rounds),
        },
        leaders: leaders.rows.map((row) => ({
            name: row.name,
            wagered: Number(row.wagered),
            net: Number(row.net),
            rounds: Number(row.rounds),
        })),
        biggestWins: biggest.rows.map((row) => ({
            name: row.name,
            game: row.game,
            bet: Number(row.bet),
            payout: Number(row.payout),
            multiplier: Number(row.payout) / Number(row.bet),
            createdAt: row.created_at,
        })),
    });
});

// Applies a balance change only if the balance is at least `required`; returns the new balance or null.
export async function adjustBalance(
    userId: string,
    delta: number,
    required: number,
    client?: PoolClient,
): Promise<number | null> {
    const result = await (client ?? getPool()).query<{ balance: string }>(
        `UPDATE players
         SET data = jsonb_set(
             data,
             '{balance}',
             to_jsonb((data->>'balance')::numeric + $2::numeric)
         )
         WHERE id = $1 AND (data->>'balance')::numeric >= $3::numeric
         RETURNING data->>'balance' AS balance`,
        [userId, delta, required],
    );
    if (result.rowCount === 0) {
        return null;
    }
    if (!client) await Player.invalidate(userId);
    return Number(result.rows[0].balance);
}

async function currentBalance(userId: string): Promise<number> {
    const result = await getPool().query<{ balance: string }>(
        `SELECT data->>'balance' AS balance FROM players WHERE id = $1`,
        [userId],
    );
    return Number(result.rows[0]?.balance ?? 0);
}

casinoRouter.get("/balance", async (_request, response) => {
    const player = await Player.findById(response.locals.userId);
    if (!player) {
        response.status(404).json({ error: "Player not found" });
        return;
    }

    response.json({
        balance: player.balance,
        casinoPayoutMultiplier: player.casinoPayoutMultiplier,
    });
});

casinoRouter.get("/plinko", async (request, response) => {
    const rows = Number(request.query.rows);
    const risk = request.query.risk;
    if (!isRows(rows) || !isRisk(risk)) {
        response.status(400).json({ error: "Invalid rows or risk" });
        return;
    }

    const player = await Player.findById(response.locals.userId);
    if (!player) {
        response.status(404).json({ error: "Player not found" });
        return;
    }

    response.json({
        rows,
        risk,
        casinoPayoutMultiplier: player.casinoPayoutMultiplier,
        multipliers: plinkoMultipliers(rows, risk, player.casinoPayoutMultiplier),
    });
});

casinoRouter.post("/plinko", async (request, response) => {
    const { bet, balls, rows, risk }: Record<string, unknown> =
        request.body ?? {};
    if (typeof bet !== "number" || !Number.isSafeInteger(bet) || bet < 1) {
        response.status(400).json({ error: "Bet must be a whole number of at least 1" });
        return;
    }
    if (
        typeof balls !== "number" ||
        !Number.isInteger(balls) ||
        balls < 1 ||
        balls > PLINKO_MAX_BALLS
    ) {
        response
            .status(400)
            .json({ error: `Balls must be between 1 and ${PLINKO_MAX_BALLS}` });
        return;
    }
    if (!isRows(rows) || !isRisk(risk)) {
        response.status(400).json({ error: "Invalid rows or risk" });
        return;
    }

    const totalBet = bet * balls;
    if (!Number.isSafeInteger(totalBet)) {
        response.status(400).json({ error: "Total bet is too large" });
        return;
    }

    const userId: string = response.locals.userId;
    const player = await Player.findById(userId);
    if (!player) {
        response.status(404).json({ error: "Player not found" });
        return;
    }
    const casinoPayoutMultiplier = player.casinoPayoutMultiplier;
    const multipliers = plinkoMultipliers(rows, risk, casinoPayoutMultiplier);
    if (!Number.isSafeInteger(Math.floor(totalBet * Math.max(...multipliers)))) {
        response.status(400).json({ error: "Potential payout is too large" });
        return;
    }
    const drops = Array.from({ length: balls }, () => {
        const path = Array.from({ length: rows }, () => randomInt(2));
        const slot = path.reduce<number>((sum, step) => sum + step, 0);
        const multiplier = multipliers[slot];
        return { path, slot, multiplier, payout: Math.floor(bet * multiplier) };
    });
    const totalPayout = drops.reduce((sum, drop) => sum + drop.payout, 0);
    const delta = totalPayout - totalBet;

    // One conditional update keeps the balance check and change atomic.
    const result = await getPool().query<{ balance: string }>(
        `UPDATE players
         SET data = jsonb_set(
             data,
             '{balance}',
             to_jsonb((data->>'balance')::numeric + $2::numeric)
         )
         WHERE id = $1 AND (data->>'balance')::numeric >= $3::numeric
         RETURNING data->>'balance' AS balance`,
        [userId, delta, totalBet],
    );

    if (result.rowCount === 0) {
        const exists = await Player.exists(userId);
        response
            .status(exists ? 400 : 404)
            .json({ error: exists ? "Insufficient balance" : "Player not found" });
        return;
    }

    await Player.invalidate(userId);
    await recordBets(
        userId,
        "plinko",
        drops.map((drop) => ({ bet, payout: drop.payout })),
        response.locals.username,
    );

    response.json({
        drops,
        multipliers,
        casinoPayoutMultiplier,
        totalBet,
        totalPayout,
        balance: Number(result.rows[0].balance),
    });
});

// Pass the Bills: a circle of players each put down BILLS_PER_PLAYER bills and pass them around with dice.

const BILLS_PER_PLAYER = 3;
const BILLS_MIN_PLAYERS = 3;
const BILLS_MAX_PLAYERS = 8;
// Indexed by players - BILLS_MIN_PLAYERS: 3 players (2 opponents) up to 8.
const BILLS_MULTIPLIERS = [1, 1.25, 1.5, 1.75, 2, 4];
const BILLS_MAX_TURNS = 2000;
const BILLS_FACES = ["circle", "star", "left", "right"] as const;

type BillsFace = (typeof BILLS_FACES)[number];

interface BillsTurn {
    seat: number;
    dice: BillsFace[];
    bills: number[];
    center: number;
}

function simulateBills(players: number) {
    const bills = Array<number>(players).fill(BILLS_PER_PLAYER);
    let center = 0;
    let inPlay = players * BILLS_PER_PLAYER;
    let seat = randomInt(players);
    const turns: BillsTurn[] = [];
    const roll = (): BillsFace => BILLS_FACES[randomInt(BILLS_FACES.length)];

    // Seat 0 is the player. Everyone with bills rolls up to 3 dice, one per bill.
    while (inPlay > 1 && turns.length < BILLS_MAX_TURNS) {
        const count = Math.min(BILLS_PER_PLAYER, bills[seat]);
        if (count > 0) {
            const dice: BillsFace[] = [];
            for (let i = 0; i < count && inPlay > 1; i++) {
                const face = roll();
                dice.push(face);
                if (face === "left" || face === "right") {
                    const target =
                        (seat + (face === "left" ? 1 : players - 1)) % players;
                    bills[seat]--;
                    bills[target]++;
                } else if (face === "star") {
                    bills[seat]--;
                    center++;
                    inPlay--;
                }
            }
            turns.push({ seat, dice, bills: [...bills], center });
        }
        seat = (seat + 1) % players;
    }

    // The holder of the last bill must roll a circle. Left/right passes it on, a star is a re-roll.
    let holder = bills.findIndex((count) => count > 0);
    const finale: { seat: number; face: BillsFace }[] = [];
    let winner = -1;
    while (winner < 0) {
        const face = finale.length >= BILLS_MAX_TURNS ? "circle" : roll();
        finale.push({ seat: holder, face });
        if (face === "circle") {
            winner = holder;
        } else if (face === "left") {
            holder = (holder + 1) % players;
        } else if (face === "right") {
            holder = (holder + players - 1) % players;
        }
    }

    return { turns, finale, winner, startBills: BILLS_PER_PLAYER };
}

casinoRouter.post("/bills", async (request, response) => {
    const { bet, players }: Record<string, unknown> = request.body ?? {};
    if (typeof bet !== "number" || !Number.isSafeInteger(bet) || bet < 1) {
        response.status(400).json({ error: "Bet must be a whole number of at least 1" });
        return;
    }
    if (
        typeof players !== "number" ||
        !Number.isInteger(players) ||
        players < BILLS_MIN_PLAYERS ||
        players > BILLS_MAX_PLAYERS
    ) {
        response.status(400).json({
            error: `Players must be between ${BILLS_MIN_PLAYERS} and ${BILLS_MAX_PLAYERS}`,
        });
        return;
    }

    const stake = bet * BILLS_PER_PLAYER;
    const pot = stake * players;
    const multiplier = BILLS_MULTIPLIERS[players - BILLS_MIN_PLAYERS];
    const winnings = Math.floor(pot * multiplier);
    if (!Number.isSafeInteger(winnings)) {
        response.status(400).json({ error: "Bet is too large" });
        return;
    }

    const userId: string = response.locals.userId;
    const player = await Player.findById(userId);
    if (!player) {
        response.status(404).json({ error: "Player not found" });
        return;
    }
    if (!Number.isSafeInteger(applyHousePayoutBonus(
        winnings,
        stake,
        player.casinoPayoutMultiplier,
    ))) {
        response.status(400).json({ error: "Potential payout is too large" });
        return;
    }

    const game = simulateBills(players);
    const payout = game.winner === 0
        ? applyHousePayoutBonus(winnings, stake, player.casinoPayoutMultiplier)
        : 0;

    const nameRows = await getPool().query<{ name: string }>(
        `SELECT data->>'name' AS name
         FROM players
         WHERE id <> $1 AND COALESCE(data->>'name', '') <> ''
         ORDER BY random()
         LIMIT $2`,
        [userId, players - 1],
    );
    const names = ["You", ...nameRows.rows.map((row) => row.name)];
    while (names.length < players) {
        names.push(`Player ${names.length + 1}`);
    }

    const result = await getPool().query<{ balance: string }>(
        `UPDATE players
         SET data = jsonb_set(
             data,
             '{balance}',
             to_jsonb((data->>'balance')::numeric + $2::numeric)
         )
         WHERE id = $1 AND (data->>'balance')::numeric >= $3::numeric
         RETURNING data->>'balance' AS balance`,
        [userId, payout - stake, stake],
    );

    if (result.rowCount === 0) {
        const exists = await Player.exists(userId);
        response
            .status(exists ? 400 : 404)
            .json({ error: exists ? "Insufficient balance" : "Player not found" });
        return;
    }

    await Player.invalidate(userId);
    await recordBets(userId, "bills", [{ bet: stake, payout }], response.locals.username);

    response.json({
        ...game,
        names,
        players,
        stake,
        pot,
        multiplier,
        casinoPayoutMultiplier: player.casinoPayoutMultiplier,
        payout,
        balance: Number(result.rows[0].balance),
    });
});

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

// Serialises a player's requests until the handler has finished. The lock is not released when the
// client disconnects: the handler keeps running, and a second request must not overlap it.
function lockedPerUser(busy: Set<string>, message: string, handler: RequestHandler): RequestHandler {
    return async (request, response, next) => {
        const userId: string = response.locals.userId;
        if (busy.has(userId)) {
            response.status(429).json({ error: message });
            return;
        }
        busy.add(userId);
        try {
            await handler(request, response, next);
        } finally {
            busy.delete(userId);
        }
    };
}

const blackjackBusy = new Set<string>();
const blackjackLocked = (handler: RequestHandler) => lockedPerUser(blackjackBusy, "Please wait a moment", handler);

casinoRouter.use("/blackjack", async (_request, response, next) => {
    try {
        response.locals.casinoView = response.locals.isDeveloper && await isCasinoViewEnabled();
        next();
    } catch (error) {
        next(error);
    }
});

casinoRouter.get("/blackjack", blackjackLocked(async (_request, response) => {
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

casinoRouter.post("/blackjack/start", blackjackLocked(async (request, response) => {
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

casinoRouter.post("/blackjack/action", blackjackLocked(async (request, response) => {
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

casinoRouter.use("/painiataro", (request, response, next) => {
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

casinoRouter.get("/painiataro", painiataroLocked(async (_request, response) => {
    const userId: string = response.locals.userId;
    const state = await loadPainiataro(userId);
    response.json(state
        ? painiataroView(state)
        : { active: false });
}));

casinoRouter.post("/painiataro/start", painiataroLocked(async (request, response) => {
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

casinoRouter.post("/painiataro/action", painiataroLocked(async (request, response) => {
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

casinoRouter.post("/painiataro/continue", painiataroLocked(async (_request, response) => {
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

casinoRouter.post("/painiataro/boss", painiataroLocked(async (request, response) => {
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

casinoRouter.post("/painiataro/power", painiataroLocked(async (request, response) => {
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

casinoRouter.post("/painiataro/shop", painiataroLocked(async (request, response) => {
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

casinoRouter.post("/painiataro/cash-out", painiataroLocked(async (_request, response) => {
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

casinoRouter.post("/painiataro/quit", painiataroLocked(async (_request, response) => {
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

export default casinoRouter;
