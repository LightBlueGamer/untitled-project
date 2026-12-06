import { randomInt } from "node:crypto";
import { bestHand, compareScores, currentHandName, describeHand, HAND_NAMES, type HandDescription, POKER_RANKS, POKER_SUITS, rankValue, type PokerCard } from "./pokerHands.js";
import {
    contextualTactics, decayRecent, handBand, handClassLikelihood, holeHandClass as handClass, rangeLikelihood, recordAction, recordCompletedHand,
    type HandBand, type LearningProfile, type LearningSpeed, type LearningStreet, type Observation,
} from "./houseLearnsLearning.js";

const SIMULATIONS = 400;
export const HOUSE_STARTING_CHIPS = 5000;

type Seat = 0 | 1;
type Stage = "preflop" | "flop" | "turn" | "river" | "between" | "finished";
type PlayerAction = "fold" | "call" | "raise";

interface SeatState {
    chips: number;
    bet: number;
    total: number;
    acted: boolean;
    hole: PokerCard[];
}

interface Shoe {
    discard: PokerCard[];
    seen: PokerCard[];
    shuffle: number;
}

interface HouseEstimate {
    strength: number;
    samples: number;
    nextCards: { card: PokerCard; probability: number }[];
    opponentHands: { label: string; cards: PokerCard[]; probability: number }[];
    opponentRange: { label: string; probability: number }[];
    scenario?: HousePrediction;
}

interface HousePrediction {
    player: PokerCard[]; board: PokerCard[]; label: string; probability: number;
    boardPattern: string; boardProbability: number;
}

export interface HouseSample { rank: number; result: number }

export interface HouseActionLog {
    seat: "player" | "house";
    move: "fold" | "check" | "call" | "raise";
    amount: number;
    allIn: boolean;
}

export interface HouseSituation {
    call: number;
    pot: number;
    current: number;
    botBet: number;
    opponentBet: number;
    minRaise: number;
    cap: number;
    stack: number;
    totalChips: number;
    /** The big blind, to measure how deep the stacks are; without it the bot plays as if they were deep. */
    blind?: number;
    /** The current street, to plan the betting rounds still to come; without it only this round is considered. */
    street?: LearningStreet;
    /** How strong the bot's hand looks right now, on the same scale as the simulated opponent hands' `rank`. */
    botRank?: number;
    /** Public stacks and bets for multiway tables; omitted for the heads-up House game. */
    opponents?: { bet: number; chips: number }[];
}

export interface HouseOption {
    move: PlayerAction;
    target: number | null;
    label: string;
    ev: number;
    matchWin: number;
    foldChance: number;
    equity: number;
    /** Net chips expected from the betting rounds still to come (won when ahead or drawing, lost when outdrawn). */
    future?: number;
    /** An all-in held back because the bot is not close enough to certain of winning when called. */
    restricted?: boolean;
}

export interface HousePlan {
    foldRate: number;
    callEquity: number;
    options: HouseOption[];
    best: HouseOption;
    chosen: HouseOption;
    mixed: boolean;
    /** Why a move other than the best was played: a slow-played strong hand, a balancing bluff, or a close alternative. */
    mix?: "trap" | "bluff" | "mix";
    /** Effective stack in big blinds, when known. */
    depth?: number;
    /** Equity an all-in needs when called at this stack depth. */
    allInEquity: number;
    /** Plain-language notes on the strategy behind this plan, for the debugger. */
    notes: string[];
}

interface HouseDecisionTrace {
    hand: number;
    street: LearningStreet;
    board: PokerCard[];
    hole: PokerCard[];
    shuffle: number;
    knownDiscards: PokerCard[];
    remaining: number;
    observations: Observation[];
    estimate: HouseEstimate;
    call: number;
    pot: number;
    potOdds: number;
    canRaise: boolean;
    roll: number;
    foldAdjustment: number;
    context: ReturnType<typeof contextualTactics>;
    plan?: HousePlan;
    thinking?: HouseThinking;
    decision: PlayerAction;
    target: number | null;
    reason: string;
}

export interface HouseGame {
    version: 1;
    wager: number;
    startingChips?: number;
    hand: number;
    dealer: Seat;
    blind: number;
    deck: PokerCard[];
    board: PokerCard[];
    stage: Stage;
    turn: Seat;
    minRaise: number;
    seats: [SeatState, SeatState];
    message: string;
    revealBot: boolean;
    winner: "player" | "house" | null;
    observations?: Observation[];
    actions?: HouseActionLog[];
    shoe?: Shoe;
    reasoning?: HouseDecisionTrace[];
    /** How the last hand was won at showdown, kept until the next hand is dealt. */
    showdown?: HouseShowdown;
}

export interface HouseShowdown {
    winner: "player" | "house" | "split";
    player: HandDescription;
    bot: HandDescription;
}

export type PlayerProfile = LearningProfile;

export const emptyProfile = (): PlayerProfile => ({ actions: 0, raises: 0, calls: 0, folds: 0 });

export class HouseGameError extends Error {}

// Matches created before fixed starting stacks used the wager as each seat's chips.
const startingChips = (game: HouseGame) => game.startingChips ?? game.wager;

export function isRecoverableHouseGame(game: HouseGame, wager: number): boolean {
    if (!game || game.version !== 1 || game.wager !== wager ||
        !["preflop", "flop", "turn", "river", "between"].includes(game.stage) ||
        !Number.isSafeInteger(game.hand) || game.hand < 1 || ![0, 1].includes(game.dealer) ||
        ![0, 1].includes(game.turn) || !Number.isSafeInteger(game.blind) || game.blind < 1 ||
        !Number.isSafeInteger(game.minRaise) || game.minRaise < 1 ||
        !Array.isArray(game.deck) || !Array.isArray(game.board) || !Array.isArray(game.seats) || game.seats.length !== 2 ||
        game.winner !== null || typeof game.message !== "string" || typeof game.revealBot !== "boolean" ||
        (game.startingChips !== undefined && game.startingChips !== HOUSE_STARTING_CHIPS)) return false;
    if (game.observations !== undefined && (!Array.isArray(game.observations) ||
        game.observations.some(item => !item || !["preflop", "flop", "turn", "river"].includes(item.street) ||
            !["fold", "call", "raise"].includes(item.move) || typeof item.facing !== "boolean" ||
            typeof item.large !== "boolean"))) return false;
    if (game.reasoning !== undefined && (!Array.isArray(game.reasoning) || game.reasoning.length > 30)) return false;
    if (game.actions !== undefined && (!Array.isArray(game.actions) || game.actions.length > 200)) return false;
    for (const seat of game.seats) {
        if (!seat || !Number.isSafeInteger(seat.chips) || seat.chips < 0 ||
            !Number.isSafeInteger(seat.bet) || seat.bet < 0 ||
            !Number.isSafeInteger(seat.total) || seat.total < seat.bet ||
            typeof seat.acted !== "boolean" || !Array.isArray(seat.hole) || seat.hole.length !== 2) return false;
    }
    if (game.shoe && (!Array.isArray(game.shoe.discard) || !Array.isArray(game.shoe.seen) ||
        !Number.isSafeInteger(game.shoe.shuffle) || game.shoe.shuffle < 1)) return false;
    const cards = [...game.deck, ...game.board, ...game.seats.flatMap(seat => seat.hole), ...(game.shoe?.discard ?? [])];
    if (cards.length !== 52 || cards.some(card => !card || !POKER_RANKS.includes(card.rank) || !POKER_SUITS.includes(card.suit)) ||
        new Set(cards.map(card => `${card.rank}:${card.suit}`)).size !== 52) return false;
    if (game.shoe) {
        const discarded = new Set(game.shoe.discard.map(card => `${card.rank}:${card.suit}`));
        const seen = game.shoe.seen.map(card => card && `${card.rank}:${card.suit}`);
        if (new Set(seen).size !== seen.length || seen.some(card => !card || !discarded.has(card))) return false;
    }
    const lengths: Record<Exclude<Stage, "finished">, number[]> = {
        preflop: [0], flop: [3], turn: [4], river: [5], between: [0, 3, 4, 5],
    };
    if (!lengths[game.stage as Exclude<Stage, "finished">].includes(game.board.length)) return false;
    if (game.stage !== "between" && game.deck.length < 5 - game.board.length) return false;
    const chips = game.seats.reduce((total, seat) => total + seat.chips, 0);
    const outstanding = game.stage === "between" ? 0 : game.seats.reduce((total, seat) => total + seat.total, 0);
    return chips + outstanding === startingChips(game) * 2;
}

function post(seat: SeatState, amount: number) {
    const paid = Math.min(seat.chips, amount);
    seat.chips -= paid;
    seat.bet += paid;
    seat.total += paid;
}

function shuffle(cards: PokerCard[]): PokerCard[] {
    for (let i = cards.length - 1; i > 0; i--) {
        const j = randomInt(i + 1);
        [cards[i], cards[j]] = [cards[j], cards[i]];
    }
    return cards;
}

function deck(): PokerCard[] {
    return shuffle(POKER_RANKS.flatMap(rank => POKER_SUITS.map(suit => ({ rank, suit }))));
}

function finishHand(game: HouseGame, winner: Seat | null, showdown: boolean) {
    const [player, bot] = game.seats;
    const pot = player.total + bot.total;
    if (winner === null) {
        player.chips += Math.floor(pot / 2);
        bot.chips += Math.floor(pot / 2);
        if (pot % 2) game.seats[game.dealer === 0 ? 1 : 0].chips++;
        game.message = "The hand is tied; the pot is split.";
    } else {
        game.seats[winner].chips += pot;
        game.message = `${winner === 0 ? "You win" : "Prestigious wins"} the hand.`;
    }
    game.revealBot = showdown;
    game.winner = player.chips === 0 ? "house" : bot.chips === 0 ? "player" : null;
    game.stage = game.winner ? "finished" : "between";
}

function showdown(game: HouseGame) {
    const [player, bot] = game.seats;
    if (player.total !== bot.total) {
        const high = player.total > bot.total ? player : bot;
        const extra = Math.abs(player.total - bot.total);
        high.total -= extra;
        high.bet -= Math.min(high.bet, extra);
        high.chips += extra;
    }
    const comparison = compareScores(bestHand([...player.hole, ...game.board]), bestHand([...bot.hole, ...game.board]));
    finishHand(game, comparison === 0 ? null : comparison > 0 ? 0 : 1, true);
    const yours = describeHand([...player.hole, ...game.board]);
    const house = describeHand([...bot.hole, ...game.board]);
    game.showdown = { winner: comparison === 0 ? "split" : comparison > 0 ? "player" : "house", player: yours, bot: house };
    const kicker = yours.description === house.description ? " on the kicker" : "";
    const lower = (text: string) => text[0].toLowerCase() + text.slice(1);
    game.message = comparison === 0
        ? `The hand is tied: both have ${lower(yours.description)}; the pot is split.`
        : comparison > 0
            ? `You win the hand: your ${lower(yours.description)} beats Prestigious's ${lower(house.description)}${kicker}.`
            : `Prestigious wins the hand: its ${lower(house.description)} beats your ${lower(yours.description)}${kicker}.`;
}

function advance(game: HouseGame, last: Seat) {
    const seats = game.seats;
    const toAct = (i: Seat) => seats[i].chips > 0 &&
        (!seats[i].acted || seats[i].bet < Math.max(seats[0].bet, seats[1].bet));
    const other: Seat = last === 0 ? 1 : 0;
    if (toAct(other)) { game.turn = other; return; }
    if (toAct(last)) { game.turn = last; return; }
    while (true) {
        if (game.stage === "river") { showdown(game); return; }
        if (game.stage === "preflop") {
            game.stage = "flop";
            game.board.push(game.deck.pop()!, game.deck.pop()!, game.deck.pop()!);
        } else {
            game.stage = game.stage === "flop" ? "turn" : "river";
            game.board.push(game.deck.pop()!);
        }
        for (const seat of seats) { seat.bet = 0; seat.acted = false; }
        game.minRaise = game.blind;
        if (seats[0].chips > 0 && seats[1].chips > 0) {
            game.turn = game.dealer === 0 ? 1 : 0;
            return;
        }
    }
}

function action(game: HouseGame, seat: Seat, move: PlayerAction, amount?: number) {
    const actor = game.seats[seat];
    const other = game.seats[seat === 0 ? 1 : 0];
    const current = Math.max(actor.bet, other.bet);
    const log = (logged: HouseActionLog["move"], amount: number) => {
        (game.actions ??= []).push({ seat: seat === 0 ? "player" : "house", move: logged, amount, allIn: actor.chips === 0 });
        if (game.actions.length > 200) game.actions.splice(0, game.actions.length - 200);
    };
    if (move === "fold") {
        log("fold", 0);
        finishHand(game, seat === 0 ? 1 : 0, false);
        return;
    }
    if (move === "call") {
        const owed = Math.min(current - actor.bet, actor.chips);
        post(actor, current - actor.bet);
        log(owed > 0 ? "call" : "check", owed);
    } else if (move === "raise") {
        const cap = Math.min(actor.bet + actor.chips, other.bet + other.chips);
        if (!Number.isSafeInteger(amount) || amount === undefined || amount > cap || amount <= current ||
            (amount < current + game.minRaise && amount < cap)) throw new HouseGameError("Invalid raise amount.");
        const raise = amount - current;
        if (raise >= game.minRaise) game.minRaise = raise;
        post(actor, amount - actor.bet);
        log("raise", amount);
        other.acted = false;
    } else throw new HouseGameError("Invalid poker action.");
    actor.acted = true;
    advance(game, seat);
}

const cardKey = (card: PokerCard) => `${card.rank}:${card.suit}`;
const STREET_LENGTHS: Record<LearningStreet, number> = { preflop: 0, flop: 3, turn: 4, river: 5 };
function hasDraw(hole: PokerCard[], board: PokerCard[]): boolean {
    const cards = [...hole, ...board];
    if (POKER_SUITS.some(suit => hole.some(card => card.suit === suit) &&
        cards.filter(card => card.suit === suit).length >= 4)) return true;
    const values = (list: PokerCard[]) => new Set(list.flatMap(card => {
        const value = rankValue(card.rank);
        return value === 14 ? [14, 1] : [value];
    }));
    const all = values(cards);
    const own = values(hole);
    for (let low = 1; low <= 10; low++) {
        const window = [0, 1, 2, 3, 4].map(offset => low + offset);
        if (window.filter(value => all.has(value)).length >= 4 && window.some(value => own.has(value))) return true;
    }
    return false;
}

// Orders possible opponent holdings by how strong they look right now, used to decide which hands fold to a bet.
function holdingRank(hole: PokerCard[], board: PokerCard[]): number {
    if (!board.length) {
        const [high, low] = hole.map(card => rankValue(card.rank)).sort((a, b) => b - a);
        if (high === low) return 100 + high * 4;
        const gap = high - low;
        return high * 2 + low + (hole[0].suit === hole[1].suit ? 3 : 0) + (gap === 1 ? 2 : gap === 2 ? 1 : 0);
    }
    const score = bestHand([...hole, ...board]);
    if (board.length === 5 && compareScores(score, bestHand(board)) === 0) return 0;
    let value = 0;
    for (let i = 0; i < 6; i++) value = value * 15 + (score[i] ?? 0);
    if (score[0] === 0 && board.length < 5 && hasDraw(hole, board)) value += 15 ** 5 * 0.9;
    return value;
}

function rangeCategory(hole: PokerCard[], board: PokerCard[]): string {
    if (!board.length) {
        const [high, low] = hole.map(card => rankValue(card.rank)).sort((a, b) => b - a);
        if (high === low) return high >= 10 ? "Big pocket pair" : "Small pocket pair";
        if (low >= 10) return "Two broadway cards";
        if (high === 14) return "Ace with kicker";
        return hole[0].suit === hole[1].suit ? "Suited cards" : "Unsuited cards";
    }
    const score = bestHand([...hole, ...board]);
    if (board.length === 5 && compareScores(score, bestHand(board)) === 0) return "Playing the board";
    const name = HAND_NAMES[score[0]];
    return score[0] === 0 && board.length < 5 && hasDraw(hole, board) ? "Drawing hand" : name;
}

interface RangeHand { cards: PokerCard[]; weight: number; rank: number }

function rankedHandClasses(hands: RangeHand[]) {
    const classes = new Map<string, { label: string; cards: PokerCard[]; weight: number; best: number; hands: RangeHand[] }>();
    for (const hand of hands) {
        const label = handClass(hand.cards);
        const entry = classes.get(label);
        if (!entry) classes.set(label, { label, cards: hand.cards, weight: hand.weight, best: hand.weight, hands: [hand] });
        else {
            entry.weight += hand.weight;
            entry.hands.push(hand);
            if (hand.weight > entry.best) { entry.best = hand.weight; entry.cards = hand.cards; }
        }
    }
    return [...classes.values()].sort((a, b) => b.weight - a.weight);
}

function opponentRange(
    hole: PokerCard[], board: PokerCard[], observations: Observation[], seen: PokerCard[],
    player?: PlayerProfile, global?: PlayerProfile,
) {
    const known = new Set([...hole, ...board, ...seen].map(cardKey));
    const available = POKER_RANKS.flatMap(rank => POKER_SUITS.map(suit => ({ rank, suit })))
        .filter(card => !known.has(cardKey(card)));
    const hands: RangeHand[] = [];
    for (let i = 0; i < available.length; i++) {
        for (let j = i + 1; j < available.length; j++) {
            const cards = [available[i], available[j]];
            hands.push({ cards, weight: 1, rank: holdingRank(cards, board) });
        }
    }
    const bandsByStreet = new Map<LearningStreet, HandBand[]>();
    const classes = hands.map(hand => handClass(hand.cards));
    for (const observation of observations) {
        if (observation.move === "fold") continue;
        let bands = bandsByStreet.get(observation.street);
        if (!bands) {
            const shown = board.slice(0, STREET_LENGTHS[observation.street]);
            bands = hands.map(hand => handBand(hand.cards, shown));
            bandsByStreet.set(observation.street, bands);
        }
        const base: Record<HandBand, number> = { weak: 0, medium: 0, strong: 0 };
        for (const band of bands) base[band] += 1 / bands.length;
        const likelihood = rangeLikelihood(player, global, observation, base);
        if (!likelihood) continue;
        const classBase: Record<HandBand, Map<string, number>> = { weak: new Map(), medium: new Map(), strong: new Map() };
        hands.forEach((_hand, index) => {
            const band = bands![index];
            const map = classBase[band];
            map.set(classes[index], (map.get(classes[index]) ?? 0) + 1);
        });
        for (const band of ["weak", "medium", "strong"] as const) {
            const count = base[band] * bands.length;
            if (count) for (const [label, value] of classBase[band]) classBase[band].set(label, value / count);
        }
        const learnedClasses = handClassLikelihood(player, global, observation, classBase);
        hands.forEach((hand, index) => {
            const band = bands![index];
            hand.weight *= likelihood[band] * (learnedClasses?.[band].get(classes[index]) ?? 1);
        });
    }
    return { available, hands };
}

type PreparedRange = ReturnType<typeof prepareRange>;

function prepareRange(
    hole: PokerCard[], board: PokerCard[], observations: Observation[], seen: PokerCard[] = [],
    player?: PlayerProfile, global?: PlayerProfile,
) {
    const { available, hands } = opponentRange(hole, board, observations, seen, player, global);
    const cumulative: number[] = [];
    let total = 0;
    for (const hand of hands) cumulative.push(total += hand.weight);
    return { hole, board, available, hands, cumulative, total };
}

interface PonderSample extends HouseSample { hand: string; runout: PokerCard[] }

function runTrials(range: PreparedRange, trials: number, roll: (max: number) => number): PonderSample[] {
    const { hole, board, available, hands, cumulative, total } = range;
    const samples: PonderSample[] = [];
    for (let trial = 0; trial < trials; trial++) {
        const target = roll(1_000_000) / 1_000_000 * total;
        let low = 0;
        let high = hands.length - 1;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (cumulative[middle] > target) high = middle;
            else low = middle + 1;
        }
        const opponent = hands[low];
        const pool = available.filter(card => !opponent.cards.includes(card));
        const runout = [...board];
        while (runout.length < 5) runout.push(pool.splice(roll(pool.length), 1)[0]);
        const comparison = compareScores(bestHand([...hole, ...runout]), bestHand([...opponent.cards, ...runout]));
        samples.push({
            rank: opponent.rank, result: comparison > 0 ? 1 : comparison === 0 ? 0.5 : 0,
            hand: handKey(opponent.cards), runout,
        });
    }
    return samples;
}

export function simulateHouseTable(
    hole: PokerCard[], board: PokerCard[], observations: Observation[][],
    trials = SIMULATIONS, roll: (max: number) => number = randomInt,
): { strength: number; samples: HouseSample[]; botRank: number } {
    if (observations.length < 1 || observations.length > 5 || !Number.isInteger(trials) || trials < 1) {
        throw new RangeError("Table simulations require 1 to 5 opponents and at least one trial.");
    }
    const ranges = new Map<string, PreparedRange>();
    const opponents = observations.map(actions => {
        const key = JSON.stringify(actions);
        let range = ranges.get(key);
        if (!range) {
            range = prepareRange(hole, board, actions);
            ranges.set(key, range);
        }
        return range;
    });
    const samples: HouseSample[] = [];
    for (let trial = 0; trial < trials; trial++) {
        const used = new Set([...hole, ...board].map(cardKey));
        const hands: RangeHand[] = [];
        for (const range of opponents) {
            let hand: RangeHand | undefined;
            for (let attempt = 0; attempt < 30; attempt++) {
                const target = roll(1_000_000) / 1_000_000 * range.total;
                let low = 0;
                let high = range.hands.length - 1;
                while (low < high) {
                    const middle = (low + high) >> 1;
                    if (range.cumulative[middle] > target) high = middle;
                    else low = middle + 1;
                }
                const candidate = range.hands[low];
                if (candidate.cards.every(card => !used.has(cardKey(card)))) {
                    hand = candidate;
                    break;
                }
            }
            if (!hand) {
                const available = range.hands.filter(candidate => candidate.cards.every(card => !used.has(cardKey(card))));
                const total = available.reduce((sum, candidate) => sum + candidate.weight, 0);
                let target = roll(1_000_000) / 1_000_000 * total;
                hand = available.find(candidate => (target -= candidate.weight) < 0) ?? available[available.length - 1];
            }
            hands.push(hand);
            for (const card of hand.cards) used.add(cardKey(card));
        }
        const pool = opponents[0].available.filter(card => !used.has(cardKey(card)));
        const runout = [...board];
        while (runout.length < 5) runout.push(pool.splice(roll(pool.length), 1)[0]);
        const ours = bestHand([...hole, ...runout]);
        let winners = 1;
        for (const hand of hands) {
            const comparison = compareScores(bestHand([...hand.cards, ...runout]), ours);
            if (comparison > 0) { winners = 0; break; }
            if (comparison === 0) winners++;
        }
        samples.push({ rank: Math.max(...hands.map(hand => hand.rank)), result: winners ? 1 / winners : 0 });
    }
    return {
        strength: samples.reduce((sum, sample) => sum + sample.result, 0) / samples.length,
        samples,
        botRank: holdingRank(hole, board),
    };
}

function summarizeRange(range: PreparedRange, samples: PonderSample[]): HouseEstimate {
    const { board, available, hands, total } = range;
    const held = new Map<string, number>();
    const categories = new Map<string, number>();
    for (const hand of hands) {
        for (const card of hand.cards) held.set(cardKey(card), (held.get(cardKey(card)) ?? 0) + hand.weight);
        const category = rangeCategory(hand.cards, board);
        categories.set(category, (categories.get(category) ?? 0) + hand.weight);
    }
    const rankedClasses = rankedHandClasses(hands);
    const tally = new RunoutTally(board.length, range, rankedClasses);
    tally.add(samples);
    const scenario = tally.prediction();
    return {
        strength: samples.reduce((sum, sample) => sum + sample.result, 0) / samples.length,
        samples: samples.length,
        nextCards: board.length === 5 ? [] : available.map(card => ({
            card, probability: (1 - (held.get(cardKey(card)) ?? 0) / total) / (available.length - 2),
        })).sort((a, b) => b.probability - a.probability),
        opponentHands: rankedClasses.slice(0, 6)
            .map(entry => ({ label: entry.label, cards: entry.cards, probability: entry.weight / total })),
        opponentRange: [...categories.entries()].sort((a, b) => b[1] - a[1])
            .map(([label, weight]) => ({ label, probability: weight / total })),
        ...(scenario ? { scenario } : {}),
    };
}

function simulateHouse(
    hole: PokerCard[], board: PokerCard[], observations: Observation[], roll: (max: number) => number = randomInt,
    seen: PokerCard[] = [], player?: PlayerProfile, global?: PlayerProfile,
) {
    const range = prepareRange(hole, board, observations, seen, player, global);
    const samples = runTrials(range, SIMULATIONS, roll);
    return { estimate: summarizeRange(range, samples), samples };
}

export function estimateHouseStrength(
    hole: PokerCard[], board: PokerCard[], observations: Observation[], roll: (max: number) => number = randomInt,
    seen: PokerCard[] = [], player?: PlayerProfile, global?: PlayerProfile,
): number {
    return simulateHouse(hole, board, observations, roll, seen, player, global).estimate.strength;
}

export function houseOpponentRange(
    hole: PokerCard[], board: PokerCard[], observations: Observation[], seen: PokerCard[] = [],
    player?: PlayerProfile, global?: PlayerProfile,
) {
    return simulateHouse(hole, board, observations, () => 0, seen, player, global).estimate.opponentRange;
}

export function houseDebugEstimate(game: HouseGame, player?: PlayerProfile, global?: PlayerProfile) {
    if (game.stage === "between" || game.stage === "finished") return null;
    return {
        hand: game.hand, street: game.stage, board: [...game.board], hole: [...game.seats[1].hole],
        shuffle: game.shoe?.shuffle ?? 1, knownDiscards: [...(game.shoe?.seen ?? [])],
        remaining: game.deck.length, observations: [...(game.observations ?? [])],
        estimate: simulateHouse(game.seats[1].hole, game.board, game.observations ?? [], randomInt, game.shoe?.seen, player, global).estimate,
    };
}

export function houseLearningRates(player: PlayerProfile, global: PlayerProfile) {
    const observations = player.actions + global.actions * 0.1;
    return {
        aggression: (player.raises + global.raises * 0.1 + 2) / (observations + 6),
        foldRate: (player.folds + global.folds * 0.1 + 1) / (observations + 4),
    };
}

export function houseLearningTactics(player: PlayerProfile, global: PlayerProfile) {
    const { aggression, foldRate } = houseLearningRates(player, global);
    return {
        aggression, foldRate,
        foldAdjustment: aggression * 0.12,
        bluffChance: Math.min(0.25, 0.03 + foldRate * 0.25),
    };
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const pct = (value: number) => `${Math.round(value * 100)}%`;

const RISK_AVERSION = 2.5;
/** With deep stacks Prestigious only shoves a real part of its stack when it expects to win this often once called. */
export const ALL_IN_EQUITY = 0.9;
/** All-ins risking less than this share of the bot's stack (e.g. putting a short opponent all-in) are ordinary raises. */
const ALL_IN_RISK = 0.25;
/** Raises committing at least this share of the bot's stack are treated like an all-in. */
const COMMITTED = 0.5;
/** At or below this many big blinds stacks are short: preflop the bot shoves or folds, and all-ins are judged on chips alone. */
export const SHORT_STACK_BB = 12;
/** From this many big blinds deep, an all-in needs the full ALL_IN_EQUITY; in between, the bar rises gradually. */
const DEEP_STACK_BB = 40;
/** Approximate heads-up equilibrium: the share of hands that call a preflop all-in, by effective stack in big blinds. */
const SHOVE_CALL_RANGE: [number, number][] = [[1, 1], [3, 0.7], [5, 0.55], [8, 0.42], [10, 0.37], [15, 0.28], [20, 0.24]];
/** Raise sizes considered, as fractions of the pot after calling; the minimum raise and all-in are added. */
const RAISE_SIZES = [0.33, 0.5, 0.75, 1, 1.5];
const STREETS_LEFT: Record<LearningStreet, number> = { preflop: 3, flop: 2, turn: 1, river: 0 };
/** Each later betting round is expected to add about this share of the pot, limited by the chips left behind. */
const FUTURE_BET = 0.4;
/** A fold rate to bets that can't be exploited by always bluffing or never bluffing. */
const BALANCED_FOLD = 0.33;
/** How hard the bot leans into a player's fold-rate leak once it has enough evidence. */
const EXPLOIT = 1.5;
const TRAP_EQUITY = 0.8;
const BLUFF_EQUITY = 0.35;

// Estimated chance of winning the whole match with this many chips. Concave, so the bot avoids
// needless all-in flips when it expects to outplay the opponent over many hands.
function matchWinChance(chips: number, totalChips: number): number {
    const share = clamp(chips / totalChips, 0, 1);
    return RISK_AVERSION ? (1 - Math.exp(-RISK_AVERSION * share)) / (1 - Math.exp(-RISK_AVERSION)) : share;
}

/** Equity an all-in needs when called: none when stacks are short (it is decided on chips alone), rising to ALL_IN_EQUITY when deep. */
export function allInEquityNeeded(depth: number | undefined): number {
    if (depth === undefined) return ALL_IN_EQUITY;
    if (depth <= SHORT_STACK_BB) return 0;
    return Math.min(ALL_IN_EQUITY, 0.5 + (ALL_IN_EQUITY - 0.5) * (depth - SHORT_STACK_BB) / (DEEP_STACK_BB - SHORT_STACK_BB));
}

function shoveCallRange(depth: number): number {
    const table = SHOVE_CALL_RANGE;
    if (depth <= table[0][0]) return table[0][1];
    for (let i = 1; i < table.length; i++) {
        const [high, share] = table[i];
        if (depth <= high) {
            const [low, previous] = table[i - 1];
            return previous + (share - previous) * (depth - low) / (high - low);
        }
    }
    return table.at(-1)![1];
}

/**
 * Looks ahead to the betting rounds still to come, runout by runout. When the bot is ahead now and stays ahead
 * it gets paid a little more; when it is behind now but the runout makes its hand (a draw coming in) it gets paid
 * more, because the improvement is hidden; when it is ahead now but gets outdrawn it pays off more; and when it is
 * behind and stays behind it mostly gives up cheaply. Returns the extra chips won per win and lost per loss.
 */
function laterStreets(samples: HouseSample[], situation: HouseSituation, pot: number, room: number) {
    const streets = situation.street ? STREETS_LEFT[situation.street] : 0;
    if (!streets || situation.botRank === undefined || room <= 0 || !samples.length) return { gain: 0, loss: 0, net: 0 };
    const bet = Math.min(room, pot * FUTURE_BET * streets);
    let gain = 0;
    let loss = 0;
    let wins = 0;
    let losses = 0;
    for (const sample of samples) {
        const ahead = situation.botRank >= sample.rank;
        if (sample.result === 1) { wins++; gain += bet * (ahead ? 0.35 : 0.6); }
        else if (sample.result === 0) { losses++; loss += bet * (ahead ? 0.6 : 0.15); }
    }
    return { gain: wins ? gain / wins : 0, loss: losses ? loss / losses : 0, net: (gain - loss) / samples.length };
}

/**
 * Scores every legal action by simulated showdowns against the predicted range, looking ahead to later betting
 * rounds. Raises (several sizes) assume the opponent folds their weakest holdings, more often against bigger bets
 * and against players who have folded to bets before, leaning harder into clear leaks. With short stacks it plays
 * push-or-fold preflop and judges all-ins on chips alone. Options are ranked by estimated match-win chance; chip
 * EV is kept for the logs. `roll` (0 to 1) picks the move actually played: usually the best, but sometimes a
 * slow-played strong hand, a balancing bluff or a close alternative, so its bets give less away. A roll of 1
 * always plays the best move.
 */
export function planHouseMove(
    strength: number, samples: HouseSample[], situation: HouseSituation, roll: number,
    player: PlayerProfile, global: PlayerProfile, observation: Observation, foldBias = 1,
): HousePlan {
    const tactics = houseLearningTactics(player, global);
    const context = contextualTactics(player, global, observation, tactics.foldRate, tactics.bluffChance);
    const { call, pot, current, botBet, opponentBet, minRaise, cap, stack, totalChips, blind, street } = situation;
    const notes: string[] = [];
    const depth = blind ? cap / blind : undefined;
    const allInEquity = allInEquityNeeded(depth);
    const pushFold = depth !== undefined && depth <= SHORT_STACK_BB && street === "preflop" &&
        (!situation.opponents || situation.opponents.length === 1);
    if (depth !== undefined) {
        notes.push(depth <= SHORT_STACK_BB
            ? `Short stacks (${depth.toFixed(1)} big blinds): ${pushFold ? "push-or-fold preflop; " : ""}all-ins judged on chips alone.`
            : `Stacks ${depth.toFixed(1)} big blinds deep: an all-in needs ${pct(allInEquity)} equity when called.`);
    }
    const callEquity = clamp(strength + (call > 0 ? tactics.foldAdjustment + context.adjustment : 0), 0, 1);
    const checked = observation.move === "call" && !observation.facing ? 2 * context.checkAdjustment : 0;
    // Leaks are exploited harder as evidence builds: folding too much invites bluffs, never folding stops them.
    const confidence = context.sample / (context.sample + 30);
    const exploit = clamp(1 + EXPLOIT * (context.foldRate - BALANCED_FOLD) * confidence, 0.5, 2);
    let foldRate = context.foldRate;
    // Re-raising over the player's bet: use how they have answered being re-raised before.
    if (call > 0 && context.reraiseSample > 0) {
        const weight = context.reraiseSample / (context.reraiseSample + 10);
        foldRate = foldRate * (1 - weight) + context.reraiseFoldRate * weight;
        if (context.reraiseSample >= 3) notes.push(`When re-raised, this player has folded ${pct(context.reraiseFoldRate)} of the time.`);
    }
    foldRate = clamp((foldRate + checked) * exploit * (observation.move === "raise" ? 0.6 : 1) * foldBias, 0.02, 0.9);
    if (confidence > 0.25 && context.foldRate > BALANCED_FOLD + 0.1) notes.push(`Player folds to bets ${pct(context.foldRate)} of the time: bluffing more.`);
    if (confidence > 0.25 && context.foldRate < BALANCED_FOLD - 0.12) notes.push(`Player rarely folds (${pct(context.foldRate)}): bluffing less and betting bigger for value.`);
    if (context.revealedRaises >= 3 && context.adjustment > 0.02) notes.push(`This player's raises here are often weak: calling them down lighter (+${pct(context.adjustment)} equity).`);
    if (context.revealedRaises >= 3 && context.adjustment < -0.02) notes.push(`This player's raises here are usually strong: folding more against them (${pct(context.adjustment)} equity).`);
    if (observation.speed && observation.speed !== "normal" && observation.move !== "fold") {
        notes.push(`Player acted ${observation.speed === "fast" ? "quickly" : "slowly"}: weighing that against how strong their hand was when they acted that fast before.`);
    }
    const win = (chips: number) => matchWinChance(chips, totalChips);
    const options: HouseOption[] = [];
    if (call > 0) {
        options.push({ move: "fold", target: null, label: "Fold", ev: 0, matchWin: win(stack), foldChance: 0, equity: callEquity });
    }
    const passive = laterStreets(samples, situation, pot + call, cap - current);
    options.push({
        move: "call", target: null, label: call ? `Call ${call}` : "Check",
        ev: callEquity * (pot + call) - call + passive.net,
        matchWin: callEquity * win(stack + pot + passive.gain) + (1 - callEquity) * win(stack - call - passive.loss),
        foldChance: 0, equity: callEquity, ...(passive.net ? { future: passive.net } : {}),
    });
    if (cap > current) {
        const minimum = Math.min(cap, current + minRaise);
        const targets = new Set(pushFold ? [] : [minimum, ...RAISE_SIZES.map(fraction =>
            clamp(current + Math.floor((pot + call) * fraction), minimum, cap))]);
        targets.add(cap);
        const ordered = [...samples].sort((a, b) => a.rank - b.rank);
        for (const target of [...targets].sort((a, b) => a - b)) {
            const put = target - botBet;
            let theirCall = target - opponentBet;
            let foldChance = clamp(foldRate * 4 * theirCall / (pot + put + theirCall), 0, 0.9);
            if (situation.opponents) {
                const players = situation.opponents;
                const allFold = players.some(player => player.chips === 0) ? 0 : foldChance ** players.length;
                const calls = players.reduce((sum, player) =>
                    sum + Math.min(player.chips, Math.max(0, target - player.bet)) * (1 - foldChance), 0);
                theirCall = calls / (1 - allFold);
                foldChance = allFold;
            }
            // Preflop shoves at shallow depths: lean on how often a sound player calls an all-in, until this player shows otherwise.
            if (target === cap && street === "preflop" && depth !== undefined && depth <= 20 &&
                (!situation.opponents || situation.opponents.length === 1)) {
                const learned = confidence;
                foldChance = clamp(learned * foldChance + (1 - learned) * (1 - shoveCallRange(depth)), 0, 0.95);
            }
            const continuing = ordered.slice(Math.round(foldChance * ordered.length));
            const equity = continuing.length
                ? continuing.reduce((sum, sample) => sum + sample.result, 0) / continuing.length : strength;
            const later = laterStreets(continuing, situation, pot + put + theirCall, cap - target);
            options.push({
                move: "raise", target, label: `${target === cap ? "All-in" : "Raise"} to ${target}`,
                ev: foldChance * pot + (1 - foldChance) * (equity * (pot + put + theirCall) - put + later.net),
                matchWin: foldChance * win(stack + pot) + (1 - foldChance) *
                    (equity * win(stack + pot + theirCall + later.gain) + (1 - equity) * win(stack - put - later.loss)),
                foldChance, equity, ...(later.net ? { future: later.net } : {}),
                ...((target === cap || put >= COMMITTED * stack) && put > ALL_IN_RISK * stack && equity < allInEquity
                    ? { restricted: true } : {}),
            });
        }
    }
    const playable = options.filter(option => !option.restricted);
    const best = playable.reduce((top, option) => option.matchWin > top.matchWin ? option : top);
    if (best.future) {
        notes.push(`Looking ahead ${STREETS_LEFT[street!]} more betting round${STREETS_LEFT[street!] === 1 ? "" : "s"}: ${best.future > 0 ? "+" : ""}${Math.round(best.future)} chips expected from later bets with ${best.label.toLowerCase()}.`);
    }
    const stake = Math.max(1e-6, win(stack + pot) - win(stack));
    let chosen = best;
    let mix: HousePlan["mix"];
    let rest = roll;
    // Slow-play: a very strong hand sometimes checks or calls, so checks and calls aren't always weak. More often
    // against aggressive players, who will bet into it (so checking costs less against them).
    const quiet = playable.find(option => option.move === "call");
    if (best.move === "raise" && best.equity >= TRAP_EQUITY && street && STREETS_LEFT[street] > 0 && quiet &&
        quiet.matchWin >= best.matchWin - stake * (1 + tactics.aggression)) {
        const chance = clamp(0.08 + 0.3 * tactics.aggression, 0.08, 0.25);
        if (rest < chance) { chosen = quiet; mix = "trap"; }
        else rest = (rest - chance) / (1 - chance);
    }
    // Bluff: a weak hand sometimes bets, at roughly the share of bluffs a balanced bet of that size would contain,
    // more against players who fold too much and almost never against players who don't fold.
    if (!mix && best.move !== "raise" && strength < BLUFF_EQUITY) {
        const bluff = playable.filter(option => option.move === "raise" && option.target !== cap && option.matchWin >= best.matchWin - stake / 4)
            .sort((a, b) => b.matchWin - a.matchWin)[0];
        if (bluff) {
            const size = (bluff.target! - botBet) / Math.max(1, pot);
            const chance = clamp(size / (1 + 2 * size) * clamp(foldRate / BALANCED_FOLD, 0, 1.5), 0, 0.35);
            if (rest < chance) { chosen = bluff; mix = "bluff"; }
            else rest = (rest - chance) / (1 - chance);
        }
    }
    // Otherwise, now and then play a close alternative move (by how close it is), so nothing is fully predictable.
    if (!mix && rest < 1) {
        const byKind = new Map<string, HouseOption>();
        for (const option of playable) {
            const kind = moveKind(option, cap);
            if (!byKind.has(kind) || option.matchWin > byKind.get(kind)!.matchWin) byKind.set(kind, option);
        }
        const close = [...byKind.values()].filter(option => option.matchWin >= best.matchWin - stake / 4 && option.move !== "fold")
            .sort((a, b) => b.matchWin - a.matchWin);
        const weights = close.map(option => option === byKind.get(moveKind(best, cap)) ? 1 : Math.exp((option.matchWin - best.matchWin) / (stake / 16)) * 0.15);
        const total = weights.reduce((sum, weight) => sum + weight, 0);
        let pick = rest * total;
        const index = weights.findIndex(weight => (pick -= weight) < 0);
        const alternative = close[index];
        if (alternative && moveKind(alternative, cap) !== moveKind(best, cap)) { chosen = alternative; mix = "mix"; }
    }
    if (mix === "trap") notes.push(`Trapping: slow-playing a strong hand (${pct(best.equity)} equity) instead of ${best.label.toLowerCase()}.`);
    if (mix === "bluff") notes.push(`Bluffing: betting a weak hand (${pct(strength)} equity) so its bets aren't always strong.`);
    if (mix === "mix") notes.push(`Mixing in ${chosen.label.toLowerCase()}, a close alternative, to stay unpredictable.`);
    return {
        foldRate, callEquity, options, best, chosen, mixed: Boolean(mix), ...(mix ? { mix } : {}),
        ...(depth !== undefined ? { depth } : {}), allInEquity, notes,
    };
}

export type HouseMoveKind = "Fold" | "Check" | "Call" | "Raise" | "All-in";
const MOVE_KINDS: HouseMoveKind[] = ["Fold", "Check", "Call", "Raise", "All-in"];

export interface HouseThinking {
    ms: number;
    rounds: number;
    simulations: number;
    /** Runouts simulated while the player was deciding and reused (reweighted) for this decision. */
    pondered?: number;
    /** Every move with how strongly the bot favoured it, highest first. Unavailable and held-back moves have share 0. */
    votes: { move: HouseMoveKind; share: number; available?: boolean; restricted?: boolean }[];
    /** How many standard errors the leading move is ahead of the runner-up (null with only one move), and how many it needs. */
    certainty?: number | null;
    required?: number;
    /** Why deliberation ended: a clear leader, moves too close to matter, or the time limit. */
    stopped?: "confident" | "indifferent" | "time";
    /** The option the bot currently favours. */
    leaning?: string;
    /** Deliberation rounds carried over from anticipating this exact situation during the player's turn. */
    anticipated?: number;
    /** What the simulated runouts looked like: the player hands and community cards tried. */
    runouts?: HouseRunouts;
}

/** A summary of the runouts the bot simulated, each with a player hand drawn from its read and random unseen board cards. */
export interface HouseRunouts {
    total: number;
    /** The latest simulated runouts: the player's hand and the full board, and the result for Prestigious (1 win, 0.5 tie, 0 loss). */
    examples: { player: PokerCard[]; board: PokerCard[]; result: number }[];
    /** Next community cards that helped Prestigious most and least, with how often each came up and its equity when it did. */
    bestNext: { card: PokerCard; share: number; equity: number }[];
    worstNext: { card: PokerCard; share: number; equity: number }[];
    /** The player holdings simulated most often, with Prestigious's equity against each. */
    playerHands: { label: string; cards: PokerCard[]; share: number; equity: number }[];
    /** Most likely player holding and a board from the likeliest category given that holding. */
    prediction?: HousePrediction;
}

const RUNOUT_EXAMPLES = 6;
const NEXT_CARDS_SHOWN = 6;
const PLAYER_HANDS_SHOWN = 8;

/** Incrementally tallies simulated runouts by the next community card and by the player's hand class. */
class RunoutTally {
    private total = 0;
    private next = new Map<string, { card: PokerCard; count: number; wins: number }>();
    private hands = new Map<string, { label: string; cards: PokerCard[]; count: number; wins: number }>();
    private recent: PonderSample[] = [];
    private cards: Map<string, PokerCard[]>;
    private patterns = new Map<number, { weight: number; board: PokerCard[] }>();
    private patternWeight = 0;
    private held = new Map<string, number>();
    private handWeights = new Map<string, number>();
    private top: RangeHand | undefined;
    private topWeight: number;

    constructor(private boardLength: number, private range: PreparedRange, classes = rankedHandClasses(range.hands)) {
        this.cards = new Map(range.hands.map(hand => [handKey(hand.cards), hand.cards]));
        this.topWeight = Math.max(...range.hands.map(hand => hand.weight));
        this.top = classes.flatMap(entry => entry.hands).find(hand => hand.weight === this.topWeight);
        for (const hand of range.hands) {
            for (const card of hand.cards) this.held.set(cardKey(card), (this.held.get(cardKey(card)) ?? 0) + hand.weight);
            this.handWeights.set(handKey(hand.cards), hand.weight);
        }
    }

    add(samples: PonderSample[]): void {
        for (const sample of samples) {
            const cards = this.cards.get(sample.hand);
            if (!cards) continue;
            this.total++;
            const card = sample.runout[this.boardLength];
            if (card) {
                const entry = this.next.get(cardKey(card)) ?? { card, count: 0, wins: 0 };
                entry.count++;
                entry.wins += sample.result;
                this.next.set(cardKey(card), entry);
            }
            const label = handClass(cards);
            const hand = this.hands.get(label) ?? { label, cards, count: 0, wins: 0 };
            hand.count++;
            hand.wins += sample.result;
            this.hands.set(label, hand);
            const future = sample.runout.slice(this.boardLength);
            if (this.top && this.top.cards.every(topCard => !future.some(card => cardKey(card) === cardKey(topCard)))) {
                let mass = this.range.total;
                for (const card of future) mass -= this.held.get(cardKey(card)) ?? 0;
                for (let i = 0; i < future.length; i++) {
                    for (let j = i + 1; j < future.length; j++)
                        mass += this.handWeights.get(handKey([future[i], future[j]])) ?? 0;
                }
                if (mass <= this.range.total * 1e-10) {
                    const used = new Set(future.map(cardKey));
                    mass = this.range.hands.reduce((sum, hand) =>
                        sum + (hand.cards.every(card => !used.has(cardKey(card))) ? hand.weight : 0), 0);
                }
                if (!(mass > 0)) throw new Error("Cannot weight an impossible simulated board.");
                // Correct for the range's uneven chance of producing this board before conditioning on the guessed hand.
                const weight = this.range.total / mass;
                const pattern = bestHand(sample.runout)[0];
                const entry = this.patterns.get(pattern) ?? { weight: 0, board: sample.runout };
                entry.weight += weight;
                this.patternWeight += weight;
                this.patterns.set(pattern, entry);
            }
        }
        this.recent = [...this.recent, ...samples.slice(-RUNOUT_EXAMPLES)].slice(-RUNOUT_EXAMPLES);
    }

    prediction(): HousePrediction | undefined {
        if (!this.top || !this.patternWeight) return undefined;
        const [pattern, entry] = [...this.patterns.entries()].sort((a, b) => b[1].weight - a[1].weight || a[0] - b[0])[0];
        return { player: this.top.cards, board: entry.board, label: handClass(this.top.cards), probability: this.topWeight / this.range.total,
            boardPattern: HAND_NAMES[pattern], boardProbability: entry.weight / this.patternWeight };
    }

    summary(): HouseRunouts {
        const total = Math.max(1, this.total);
        const next = [...this.next.values()]
            .map(({ card, count, wins }) => ({ card, share: count / total, equity: wins / count }))
            .sort((a, b) => b.equity - a.equity);
        const shown = Math.min(NEXT_CARDS_SHOWN, Math.floor(next.length / 2));
        const prediction = this.prediction();
        return {
            total: this.total,
            examples: this.recent.flatMap(sample => {
                const player = this.cards.get(sample.hand);
                return player ? [{ player, board: sample.runout, result: sample.result }] : [];
            }),
            bestNext: next.slice(0, shown),
            worstNext: shown ? next.slice(-shown).reverse() : [],
            playerHands: [...this.hands.values()]
                .sort((a, b) => b.count - a.count)
                .slice(0, PLAYER_HANDS_SHOWN)
                .map(({ label, cards, count, wins }) => ({ label, cards, share: count / total, equity: wins / count })),
            ...(prediction ? { prediction } : {}),
        };
    }
}

/** What Prestigious expects to do if the player takes a particular action, deliberated during the player's turn. */
export interface HouseAnticipation {
    label: string;
    /** The action would end the betting round, so the bot cannot plan its reply until the next card is seen. */
    closes: boolean;
    rounds: number;
    votes: HouseThinking["votes"];
    certainty: number | null;
    leaning?: HouseMoveKind;
}

export interface HouseThought {
    hand: number;
    street: Stage;
    actions: number;
    estimate: HouseEstimate;
    plan: HousePlan;
    roll: number;
    thinking: HouseThinking;
}

/** Runouts simulated during the player's turn, kept with the range weights they were drawn from. */
export interface HousePonder {
    hand: number;
    shuffle: number;
    started: number;
    range: PreparedRange;
    weights: Map<string, number>;
    /** A uniform random reservoir of every runout simulated so far, capped at `limit`. */
    samples: PonderSample[];
    limit: number;
    /** How many runouts have been simulated in total. */
    generated: number;
    scenarios: HouseScenario[];
    tally: RunoutTally;
}

interface Deliberation {
    available: Set<HouseMoveKind>;
    restricted: Set<HouseMoveKind>;
    confidence: Map<HouseMoveKind, number>;
    history: Map<HouseMoveKind, number>[];
    rounds: number;
}

interface HouseScenario {
    label: string;
    closes: boolean;
    /** Identifies the resulting position: the action count and the last action taken. */
    actions: number;
    last: string;
    situation?: HouseSituation;
    observation?: Observation;
    range?: PreparedRange;
    player?: PlayerProfile;
    global?: PlayerProfile;
    stake?: number;
    deliberation: Deliberation;
}

const newDeliberation = (): Deliberation => ({
    available: new Set(), restricted: new Set(), confidence: new Map(), history: [], rounds: 0,
});

function recordPlan(deliberation: Deliberation, plan: HousePlan, situation: HouseSituation): void {
    for (const option of plan.options) {
        const kind = moveKind(option, situation.cap);
        deliberation.available.add(kind);
        if (option.restricted) deliberation.restricted.add(kind);
    }
    for (const [kind, share] of moveConfidence(plan, situation)) {
        deliberation.confidence.set(kind, (deliberation.confidence.get(kind) ?? 0) + share);
    }
    deliberation.rounds++;
}

function deliberationVotes(deliberation: Deliberation): HouseThinking["votes"] {
    const { confidence, available, restricted, rounds } = deliberation;
    return MOVE_KINDS.map(move => ({
        move, share: (confidence.get(move) ?? 0) / Math.max(1, rounds), available: available.has(move),
        ...(restricted.has(move) && !confidence.get(move) ? { restricted: true } : {}),
    })).sort((a, b) => b.share - a.share || Number(b.available) - Number(a.available));
}

const PONDER_RESERVOIR = 60_000;
// Field by field, since stored games come back from jsonb with their keys reordered.
const actionKey = (game: HouseGame) => {
    const last = game.actions?.at(-1);
    return last ? `${last.seat}:${last.move}:${last.amount}:${last.allIn}` : "";
};
const batchStrength = (batch: HouseSample[]) => batch.reduce((sum, sample) => sum + sample.result, 0) / batch.length;
const randomFoldBias = () => 0.7 + randomInt(601) / 1000;

export interface HouseThinkOptions {
    minMs?: number;
    /** Soft target: until then a clear lead is required, afterwards the bar is gradually lowered. */
    targetMs?: number;
    /** Absolute limit on deliberation. */
    maxMs?: number;
    roundMs?: number;
    ponder?: HousePonder | null;
    onProgress?: (thinking: HouseThinking) => void;
}

function botSituation(game: HouseGame) {
    const bot = game.seats[1];
    const opponent = game.seats[0];
    const current = Math.max(bot.bet, opponent.bet);
    const call = Math.min(current - bot.bet, bot.chips);
    const pot = bot.total + opponent.total - Math.max(0, current - bot.bet - call);
    const last = game.observations?.at(-1);
    const observation: Observation = last?.street === game.stage
        ? last : { street: game.stage as LearningStreet, move: "fold", facing: false, large: false };
    const cap = Math.min(bot.bet + bot.chips, opponent.bet + opponent.chips);
    const situation: HouseSituation = {
        call, pot, current, botBet: bot.bet, opponentBet: opponent.bet, minRaise: game.minRaise, cap,
        stack: bot.chips, totalChips: startingChips(game) * 2,
        blind: game.blind, street: game.stage as LearningStreet, botRank: holdingRank(bot.hole, game.board),
    };
    return { situation, observation, canRaise: cap > current };
}

const moveKind = (option: HouseOption, cap: number): HouseMoveKind => option.move === "fold" ? "Fold"
    : option.move === "call" ? (option.label === "Check" ? "Check" : "Call")
        : option.target === cap ? "All-in" : "Raise";

/**
 * Turns a plan into a confidence for each move: a softmax over each move's best match-win chance, where
 * a gap worth a quarter of the pot's effect on the match is treated as a clear but not certain preference.
 */
function moveMatchWins(plan: HousePlan, situation: HouseSituation): Map<HouseMoveKind, number> {
    const best = new Map<HouseMoveKind, number>();
    for (const option of plan.options) {
        if (option.restricted) continue;
        const kind = moveKind(option, situation.cap);
        best.set(kind, Math.max(best.get(kind) ?? -Infinity, option.matchWin));
    }
    return best;
}

function potStake(situation: HouseSituation): number {
    return matchWinChance(situation.stack + situation.pot, situation.totalChips) -
        matchWinChance(situation.stack, situation.totalChips);
}

function moveConfidence(plan: HousePlan, situation: HouseSituation): Map<HouseMoveKind, number> {
    const best = new Map<HouseMoveKind, number>();
    for (const option of plan.options) {
        if (option.restricted) continue;
        const kind = moveKind(option, situation.cap);
        best.set(kind, Math.max(best.get(kind) ?? -Infinity, option.matchWin));
    }
    const temperature = Math.max(1e-6, potStake(situation) / 4);
    const top = Math.max(...best.values());
    const raw = [...best.entries()].map(([kind, value]) => [kind, Math.exp((value - top) / temperature)] as const);
    const total = raw.reduce((sum, [, value]) => sum + value, 0);
    return new Map(raw.map(([kind, value]) => [kind, value / total]));
}

export function houseBotToAct(game: HouseGame): boolean {
    return game.stage !== "between" && game.stage !== "finished" && game.turn === 1;
}

export function housePlayerToAct(game: HouseGame): boolean {
    return game.stage !== "between" && game.stage !== "finished" && game.turn === 0;
}

const handKey = (cards: PokerCard[]) => cards.map(cardKey).sort().join("|");

function rangeWeights(range: PreparedRange): Map<string, number> {
    return new Map(range.hands.map(hand => [handKey(hand.cards), hand.weight / range.total]));
}

/** Starts pondering the current hand while the player decides; uses only what the bot may see. */
export function createHousePonder(
    game: HouseGame, player: PlayerProfile, global: PlayerProfile, limit = PONDER_RESERVOIR,
): HousePonder {
    if (!housePlayerToAct(game)) throw new HouseGameError("Prestigious can only ponder during the player's turn.");
    const range = prepareRange(game.seats[1].hole, game.board, game.observations ?? [], game.shoe?.seen, player, global);
    return {
        hand: game.hand, shuffle: game.shoe?.shuffle ?? 1, started: Date.now(), range, weights: rangeWeights(range),
        samples: [], limit, generated: 0, scenarios: anticipatedScenarios(game, player, global),
        tally: new RunoutTally(game.board.length, range),
    };
}

/**
 * The player's likely replies: checking or calling, and a pot-sized raise. Each is applied to a throwaway
 * copy; if the bot would then act on the same street, its reply is deliberated during the player's turn. If
 * the action would end the betting round the scenario is only labelled, so no undealt card is ever used.
 */
function anticipatedScenarios(game: HouseGame, player: PlayerProfile, global: PlayerProfile): HouseScenario[] {
    const [you, bot] = game.seats;
    const current = Math.max(you.bet, bot.bet);
    const call = current - you.bet;
    const cap = Math.min(you.bet + you.chips, bot.bet + bot.chips);
    const pot = you.total + bot.total + call;
    const actions: { label: string; move: PlayerAction; amount?: number }[] = [
        { label: call ? `If the player calls ${Math.min(call, you.chips)}` : "If the player checks", move: "call" },
    ];
    if (cap > current) {
        const target = clamp(current + pot, Math.min(cap, current + game.minRaise), cap);
        actions.push({ label: target === cap ? `If the player goes all-in (${target})` : `If the player raises to ${target}`, move: "raise", amount: target });
    }
    return actions.map(({ label, move, amount }) => {
        const copy = structuredClone(game);
        const copyPlayer = structuredClone(player);
        const copyGlobal = structuredClone(global);
        playHouseAction(copy, move, amount, copyPlayer, copyGlobal, { bot: false });
        const closes = !houseBotToAct(copy) || copy.hand !== game.hand || copy.board.length !== game.board.length;
        const scenario: HouseScenario = {
            label, closes, actions: copy.actions?.length ?? 0, last: actionKey(copy),
            deliberation: newDeliberation(),
        };
        if (closes) return scenario;
        const { situation, observation } = botSituation(copy);
        return {
            ...scenario, situation, observation, player: copyPlayer, global: copyGlobal, stake: Math.max(1e-6, potStake(situation)),
            range: prepareRange(copy.seats[1].hole, copy.board, copy.observations ?? [], copy.shoe?.seen, copyPlayer, copyGlobal),
        };
    });
}

/**
 * Simulates another batch of runouts: they join a uniform reservoir (so memory stays bounded however long the
 * player thinks), and each anticipated reply is re-planned from the batch reweighted to its range.
 */
export function ponderHouseRound(ponder: HousePonder, trials = SIMULATIONS): void {
    const batch = runTrials(ponder.range, trials, randomInt);
    ponder.tally.add(batch);
    for (const sample of batch) {
        ponder.generated++;
        if (ponder.samples.length < ponder.limit) ponder.samples.push(sample);
        else {
            const slot = randomInt(ponder.generated);
            if (slot < ponder.limit) ponder.samples[slot] = sample;
        }
    }
    for (const scenario of ponder.scenarios) {
        if (scenario.closes) continue;
        const reweighted = reweightSamples(batch, ponder.weights, [], scenario.range!);
        if (reweighted.length < 20) continue;
        const plan = planHouseMove(
            batchStrength(reweighted), reweighted, scenario.situation!, 1, scenario.player!, scenario.global!, scenario.observation!, randomFoldBias(),
        );
        recordPlan(scenario.deliberation, plan, scenario.situation!);
        scenario.deliberation.history.push(moveMatchWins(plan, scenario.situation!));
    }
}

/** The player hands and community cards simulated so far during the player's turn. */
export const housePonderRunouts = (ponder: HousePonder): HouseRunouts => ponder.tally.summary();

/** What the bot currently expects to do after each likely player action. */
export function houseAnticipations(ponder: HousePonder): HouseAnticipation[] {
    return ponder.scenarios.map(scenario => {
        const { deliberation } = scenario;
        const votes = scenario.closes ? [] : deliberationVotes(deliberation);
        const certainty = deliberation.history.length ? settledDecision(deliberation.history, scenario.stake ?? 1).certainty : 0;
        return {
            label: scenario.label, closes: scenario.closes, rounds: deliberation.rounds, votes, certainty,
            ...(votes[0]?.share ? { leaning: votes[0].move } : {}),
        };
    });
}

/**
 * Reuses pondered runouts for the current decision: runouts that contradict the cards revealed since are
 * dropped, and the rest are reweighted from the old range to the new one (which reflects the player's latest
 * action), then resampled down to their effective sample size.
 */
function reusePondered(ponder: HousePonder | null | undefined, game: HouseGame, range: PreparedRange): PonderSample[] {
    if (!ponder || ponder.hand !== game.hand || ponder.shuffle !== (game.shoe?.shuffle ?? 1) || !ponder.samples.length) return [];
    return reweightSamples(ponder.samples, ponder.weights, game.board, range);
}

/** Importance-resamples runouts drawn from one range (`weights`) to another, dropping ones the board contradicts. */
function reweightSamples(
    samples: PonderSample[], weights: Map<string, number>, revealed: PokerCard[], range: PreparedRange,
): PonderSample[] {
    const board = new Set(revealed.map(cardKey));
    const current = new Map(range.hands.map(hand => [handKey(hand.cards), hand]));
    const kept: { sample: PonderSample; weight: number }[] = [];
    for (const sample of samples) {
        if (sample.runout.slice(0, board.size).some(card => !board.has(cardKey(card)))) continue;
        const hand = current.get(sample.hand);
        const before = weights.get(sample.hand);
        if (!hand || !before) continue;
        const weight = hand.weight / range.total / before;
        if (weight > 0) kept.push({ sample: { ...sample, rank: hand.rank }, weight });
    }
    if (!kept.length) return [];
    const sum = kept.reduce((total, item) => total + item.weight, 0);
    const squares = kept.reduce((total, item) => total + item.weight ** 2, 0);
    const count = Math.floor(Math.min(kept.length, sum ** 2 / squares));
    const cumulative: number[] = [];
    let running = 0;
    for (const item of kept) cumulative.push(running += item.weight);
    const reused: PonderSample[] = [];
    for (let i = 0; i < count; i++) {
        const target = randomInt(1_000_000) / 1_000_000 * running;
        let low = 0;
        let high = kept.length - 1;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (cumulative[middle] > target) high = middle;
            else low = middle + 1;
        }
        reused.push(kept[low].sample);
    }
    return reused;
}

/**
 * Required lead (in standard errors) for the best move: 2.5 for small pots up to 4 when the pot and call are
 * as large as the bot's stack, held until `targetMs` and then relaxed linearly to 1 at `maxMs`.
 */
export function requiredCertainty(ms: number, targetMs: number, maxMs: number, importance = 0): number {
    const strict = 2.5 + 1.5 * clamp(importance, 0, 1);
    if (ms <= targetMs) return strict;
    return strict - (strict - 1) * Math.min(1, (ms - targetMs) / Math.max(1, maxMs - targetMs));
}

const MAX_THINK_SAMPLES = 150_000;
const MIN_BATCHES = 20;

/**
 * Deliberates for at least `minMs` and until the decision is settled. Each round simulates a fresh batch of
 * runouts, re-plans from every runout so far (including ones pondered during the player's turn) under a slightly
 * different read on how often the player folds, and scores every move. It stops once the leading move is ahead
 * of the runner-up by enough standard errors (accounting for both the fold-read spread between rounds and the
 * simulation noise), or once the top moves are too close to matter. Until `targetMs` a clear lead is required;
 * after that the bar is lowered gradually, and `maxMs` is an absolute limit.
 */
export async function thinkHouseMove(
    game: HouseGame, player: PlayerProfile, global: PlayerProfile, options: HouseThinkOptions = {},
): Promise<HouseThought> {
    if (!houseBotToAct(game)) throw new HouseGameError("It is not Prestigious's turn.");
    const { minMs = 5000, maxMs = 240_000, roundMs = 250, onProgress } = options;
    const targetMs = Math.min(options.targetMs ?? 30_000, maxMs);
    const started = Date.now();
    const bot = game.seats[1];
    const { situation, observation } = botSituation(game);
    const range = prepareRange(bot.hole, game.board, game.observations ?? [], game.shoe?.seen, player, global);
    const all = reusePondered(options.ponder, game, range);
    const pondered = all.length;
    const tally = new RunoutTally(game.board.length, range);
    tally.add(all);
    const last = actionKey(game);
    const scenario = options.ponder?.hand === game.hand ? options.ponder.scenarios.find(item =>
        !item.closes && item.actions === (game.actions?.length ?? 0) && item.last === last && item.deliberation.rounds) : undefined;
    const deliberation: Deliberation = scenario ? {
        available: new Set(scenario.deliberation.available), restricted: new Set(scenario.deliberation.restricted),
        confidence: new Map(scenario.deliberation.confidence), history: [...scenario.deliberation.history],
        rounds: scenario.deliberation.rounds,
    } : newDeliberation();
    const anticipated = deliberation.rounds;
    const { history } = deliberation;
    let leaning: string | undefined;
    const stake = Math.max(1e-6, potStake(situation));
    const importance = (situation.pot + situation.call) / Math.max(1, situation.stack);
    let rounds = 0;
    let certainty: number | null = 0;
    let required = requiredCertainty(0, targetMs, maxMs, importance);
    let stopped: HouseThinking["stopped"];
    const summary = (): HouseThinking => ({
        ms: Date.now() - started, rounds, simulations: all.length, pondered,
        votes: deliberationVotes(deliberation),
        certainty, required, ...(stopped ? { stopped } : {}), ...(leaning ? { leaning } : {}),
        ...(anticipated ? { anticipated } : {}), runouts: tally.summary(),
    });
    const batchPlan = (batch: HouseSample[], bias: number) => moveMatchWins(planHouseMove(
        batchStrength(batch), batch, situation, 1, player, global, observation, bias,
    ), situation);
    // A matched anticipation already holds batch plans of these same pondered runouts.
    if (!scenario) {
        for (let offset = 0; offset + SIMULATIONS <= pondered; offset += SIMULATIONS) {
            history.push(batchPlan(all.slice(offset, offset + SIMULATIONS), randomFoldBias()));
        }
    }
    for (;;) {
        const batch = runTrials(range, SIMULATIONS, randomInt);
        tally.add(batch);
        if (all.length < MAX_THINK_SAMPLES) all.push(...batch);
        const strength = all.reduce((sum, sample) => sum + sample.result, 0) / all.length;
        const bias = randomFoldBias();
        history.push(batchPlan(batch, bias));
        const plan = planHouseMove(strength, all, situation, 1, player, global, observation, bias);
        recordPlan(deliberation, plan, situation);
        leaning = plan.best.label;
        rounds++;
        const ms = Date.now() - started;
        ({ certainty, stopped } = settledDecision(history, stake));
        required = requiredCertainty(ms, targetMs, maxMs, importance);
        if (stopped === "confident" && certainty !== null && certainty < required) stopped = undefined;
        if (!stopped && ms >= maxMs) stopped = "time";
        if (ms < minMs) stopped = undefined;
        onProgress?.(summary());
        if (stopped) break;
        await new Promise(resolve => setTimeout(resolve, Math.max(0, Math.min(roundMs, maxMs - ms))));
    }
    const estimate = summarizeRange(range, all);
    const roll = randomInt(1000) / 1000;
    const plan = planHouseMove(estimate.strength, all, situation, roll, player, global, observation);
    return { hand: game.hand, street: game.stage, actions: game.actions?.length ?? 0, estimate, plan, roll, thinking: summary() };
}

/**
 * How settled the decision is, by batch means: every batch of runouts is planned on its own under its own
 * read on the player's folding, giving independent estimates of how far the leading move is ahead of the
 * runner-up. Their mean over its standard error covers both simulation noise and uncertainty about the player.
 */
function settledDecision(
    history: Map<HouseMoveKind, number>[], stake: number,
): { certainty: number | null; stopped?: "confident" | "indifferent" } {
    const kinds = [...history[0].keys()].filter(kind => history.every(round => round.has(kind)));
    if (kinds.length < 2) return { certainty: null, stopped: "confident" };
    const mean = (kind: HouseMoveKind) => history.reduce((sum, round) => sum + round.get(kind)!, 0) / history.length;
    const [leader, runnerUp] = kinds.sort((a, b) => mean(b) - mean(a));
    const gaps = history.map(round => round.get(leader)! - round.get(runnerUp)!);
    if (gaps.length < MIN_BATCHES) return { certainty: 0 };
    const gap = gaps.reduce((sum, value) => sum + value, 0) / gaps.length;
    const variance = gaps.reduce((sum, value) => sum + (value - gap) ** 2, 0) / (gaps.length - 1);
    const error = Math.sqrt(variance / gaps.length);
    const certainty = gap / Math.max(error, 1e-12);
    if (gap + 2 * error < 0.01 * stake) return { certainty, stopped: "indifferent" };
    return { certainty, stopped: "confident" };
}

function botMove(game: HouseGame, player: PlayerProfile, global: PlayerProfile, thought?: HouseThought) {
    const bot = game.seats[1];
    const { situation, observation, canRaise } = botSituation(game);
    const { call, pot } = situation;
    let estimate: HouseEstimate;
    let plan: HousePlan;
    let roll: number;
    if (thought) {
        ({ estimate, plan, roll } = thought);
    } else {
        const simulated = simulateHouse(bot.hole, game.board, game.observations ?? [], randomInt, game.shoe?.seen, player, global);
        estimate = simulated.estimate;
        roll = randomInt(1000) / 1000;
        plan = planHouseMove(estimate.strength, simulated.samples, situation, roll, player, global, observation);
    }
    const { move: decision, target } = plan.chosen;
    const tactics = houseLearningTactics(player, global);
    const context = contextualTactics(player, global, observation, tactics.foldRate, tactics.bluffChance);
    const kind = decision === "raise" ? (plan.chosen.equity >= 0.5 ? "value raise" : "bluff raise for fold equity")
        : decision === "fold" ? "fold: continuing loses chips on average" : call ? "call" : "check";
    const instead = plan.best.label.toLowerCase();
    const reason = plan.mix === "trap" ? `${kind}: trapping with a strong hand instead of ${instead}`
        : plan.mix === "bluff" ? `bluff raise to balance its bets (instead of ${instead})`
            : plan.mixed ? `${kind} (mixed in instead of ${instead} to stay unpredictable)` : kind;
    (game.reasoning ??= []).push({
        hand: game.hand, street: game.stage as LearningStreet, board: [...game.board], hole: [...bot.hole],
        shuffle: game.shoe?.shuffle ?? 1, knownDiscards: [...(game.shoe?.seen ?? [])], remaining: game.deck.length,
        observations: [...(game.observations ?? [])], estimate, call, pot,
        potOdds: call > 0 ? call / (pot + call) : 0, canRaise, roll, foldAdjustment: tactics.foldAdjustment,
        context, plan, thinking: thought?.thinking, decision, target, reason,
    });
    if (game.reasoning.length > 30) game.reasoning.splice(0, game.reasoning.length - 30);
    if (target !== null) {
        action(game, 1, "raise", target);
        game.message = `Prestigious raised to ${target}.`;
    } else if (decision === "fold") {
        action(game, 1, "fold");
    } else {
        action(game, 1, "call");
        if (game.stage !== "between" && game.stage !== "finished") game.message = call ? "Prestigious called." : "Prestigious checked.";
    }
}

/** Applies one deliberated bot move; returns false if the game moved on since the bot started thinking. */
export function applyHouseBotMove(game: HouseGame, player: PlayerProfile, global: PlayerProfile, thought: HouseThought): boolean {
    if (!houseBotToAct(game) || thought.hand !== game.hand || thought.street !== game.stage ||
        thought.actions !== (game.actions?.length ?? 0)) return false;
    botMove(game, player, global, thought);
    if (isHandOver(game)) completeHouseLearning(game, player, global);
    return true;
}

export function nextHouseHand(game: HouseGame, profile: PlayerProfile, global: PlayerProfile, { bot: autoBot = true } = {}) {
    if (game.stage !== "between") throw new HouseGameError("The next hand is not available.");
    const shoe = game.shoe ??= { discard: [], seen: [], shuffle: 1 };
    if (game.hand > 0) {
        shoe.discard.push(...game.board, ...game.seats.flatMap(seat => seat.hole));
        shoe.seen.push(...game.board, ...game.seats[1].hole, ...(game.revealBot ? game.seats[0].hole : []));
    }
    if (game.deck.length < 9) {
        game.deck = shuffle([...game.deck, ...shoe.discard]);
        shoe.discard = [];
        shoe.seen = [];
        shoe.shuffle++;
    }
    game.hand++;
    game.dealer = game.dealer === 0 ? 1 : 0;
    // The small blind rises 10% every hand, rounded up, and the big blind is always exactly twice it;
    // integer arithmetic avoids 10 * 1.1 rounding up to 12.
    const smallBlind = Math.ceil(Math.ceil(game.blind / 2) * 11 / 10);
    game.blind = game.hand === 1 ? 20 : Math.min(startingChips(game) * 2, smallBlind * 2);
    game.board = [];
    game.stage = "preflop";
    game.revealBot = false;
    delete game.showdown;
    game.observations = [];
    game.actions = [];
    game.message = `Hand ${game.hand}.`;
    game.minRaise = game.blind;
    for (const seat of game.seats) {
        seat.bet = 0;
        seat.total = 0;
        seat.acted = false;
        seat.hole = [game.deck.pop()!, game.deck.pop()!];
    }
    post(game.seats[game.dealer], Math.ceil(game.blind / 2));
    post(game.seats[game.dealer === 0 ? 1 : 0], game.blind);
    game.turn = game.dealer;
    const [player, bot] = game.seats;
    if ((!player.chips && bot.bet >= player.bet) || (!bot.chips && player.bet >= bot.bet)) {
        player.acted = true;
        bot.acted = true;
        advance(game, game.dealer);
    } else if (game.seats[game.dealer].chips === 0) advance(game, game.dealer);
    if (autoBot) playBot(game, profile, global);
}

export function newHouseGame(wager: number, profile: PlayerProfile, global: PlayerProfile, options: { bot?: boolean } = {}): HouseGame {
    const seat = (): SeatState => ({ chips: HOUSE_STARTING_CHIPS, bet: 0, total: 0, acted: false, hole: [] });
    const game: HouseGame = {
        version: 1, wager, startingChips: HOUSE_STARTING_CHIPS, hand: 0, dealer: 1, blind: 20, deck: deck(), board: [], stage: "between",
        turn: 0, minRaise: 20, seats: [seat(), seat()], message: "", revealBot: false, winner: null,
    };
    nextHouseHand(game, profile, global, options);
    return game;
}

export function playBot(game: HouseGame, profile: PlayerProfile, global: PlayerProfile) {
    while (game.stage !== "between" && game.stage !== "finished" && game.turn === 1) botMove(game, profile, global);
}

/** Actions quicker than this count as fast, slower than SLOW_MS as slow; a player's timing can be a tell. */
const FAST_MS = 2500;
const SLOW_MS = 12_000;

export const actionSpeed = (ms: number): LearningSpeed => ms < FAST_MS ? "fast" : ms > SLOW_MS ? "slow" : "normal";

/** `ms` is how long the player took to act, if known; like a player across the table, the bot may notice it. */
export function playHouseAction(
    game: HouseGame, move: PlayerAction, amount: number | undefined, profile: PlayerProfile, global: PlayerProfile,
    { bot = true, ms }: { bot?: boolean; ms?: number } = {},
) {
    if (game.stage === "between" || game.stage === "finished" || game.turn !== 0) throw new HouseGameError("It is not your turn.");
    const current = Math.max(game.seats[0].bet, game.seats[1].bet);
    const pot = game.seats[0].total + game.seats[1].total;
    const facing = current > game.seats[0].bet;
    const last = game.actions?.at(-1);
    const reraised = facing && last?.seat === "house" && last.move === "raise" &&
        (game.observations ?? []).some(item => item.street === game.stage && item.move === "raise");
    const raised = move === "raise" && amount !== undefined ? amount - current : 0;
    const observation: Observation = {
        street: game.stage,
        move,
        facing,
        large: raised > 0 && raised >= pot / 2,
        ...(raised > 0 && raised >= pot ? { overbet: true } : {}),
        ...(reraised ? { reraised: true } : {}),
        ...(ms !== undefined && Number.isFinite(ms) ? { speed: actionSpeed(ms) } : {}),
    };
    action(game, 0, move, amount);
    profile.actions++;
    global.actions++;
    const property = move === "raise" ? "raises" : move === "fold" ? "folds" : "calls";
    profile[property]++;
    global[property]++;
    recordAction(profile, observation, { recent: true });
    recordAction(global, observation);
    (game.observations ??= []).push(observation);
    if (bot) playBot(game, profile, global);
    if (isHandOver(game)) completeHouseLearning(game, profile, global);
}

function isHandOver(game: HouseGame): boolean {
    return game.stage === "between" || game.stage === "finished";
}

export function completeHouseLearning(game: HouseGame, profile: PlayerProfile, global: PlayerProfile): void {
    if (!isHandOver(game)) throw new HouseGameError("Cannot learn hand strength during an active hand.");
    if (!game.observations?.length) return;
    decayRecent(profile);
    recordCompletedHand(profile, game.observations, game.seats[0].hole, game.board, { recent: true });
    recordCompletedHand(global, game.observations, game.seats[0].hole, game.board);
    game.observations = [];
}

export function houseGameView(game: HouseGame) {
    const [player, bot] = game.seats;
    const current = Math.max(player.bet, bot.bet);
    return {
        wager: game.wager, hand: game.hand, blind: game.blind, stage: game.stage, board: game.board,
        player: { chips: player.chips, bet: player.bet, hole: player.hole, currentHand: currentHandName([...player.hole, ...game.board]) },
        bot: { chips: bot.chips, bet: bot.bet, hole: game.revealBot ? bot.hole : [] },
        pot: game.stage === "between" || game.stage === "finished" ? 0 : player.total + bot.total,
        toCall: Math.min(player.chips, current - player.bet),
        minRaiseTo: current + game.minRaise, maxRaiseTo: Math.min(player.bet + player.chips, bot.bet + bot.chips),
        message: game.message, winner: game.winner, showdown: game.showdown ?? null,
        actions: game.actions ?? [], botThinking: houseBotToAct(game),
    };
}
