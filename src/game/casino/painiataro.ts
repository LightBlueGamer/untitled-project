import { randomInt } from "node:crypto";
import { Rarity } from "../../resources/rarities.js";

export const PAINIATARO_MIN_BET = 20;
export const PAINIATARO_HAND_SIZE = 8;
export const PAINIATARO_TURNS_PER_ROUND = 3;
export const PAINIATARO_DISCARDS_PER_ROUND = 3;
export const PAINIATARO_BOSS_QUOTA_MULTIPLIER = 1.2;
export const PAINIATARO_BOSS_REWARD = 0.1;
export const PAINIATARO_STARTING_QUOTA = 325;
export const PAINIATARO_RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"] as const;
export const PAINIATARO_SUITS = ["♠", "♥", "♦", "♣"] as const;

export type PainiataroRank = (typeof PAINIATARO_RANKS)[number];
export type PainiataroSuit = (typeof PAINIATARO_SUITS)[number];
export type PainiataroCard = { id: string; rank: PainiataroRank; suit: PainiataroSuit };
type PowerCardMatch = { suit: PainiataroSuit } | { rank: "face" | "A" };
type PowerEffect =
    | { kind: "score-add"; amount: number }
    | { kind: "quota-reduction" }
    | { kind: "free-discard" }
    | { kind: "chip-bonus"; match: PowerCardMatch; amount: number }
    | { kind: "add-deck-cards"; suit: PainiataroSuit; count: number }
    | { kind: "score-multiplier"; multiplier: number }
    | { kind: "mult-bonus"; match: PowerCardMatch; amount: number }
    | { kind: "double-chips"; match: PowerCardMatch };
type PowerDefinition = {
    name: string;
    rarity: Rarity;
    ability: string;
    active: boolean;
    effect: PowerEffect;
};
const PAINIATARO_POWER_DEFINITIONS = {
    burrowbuck: { name: "Burrowbuck", rarity: Rarity.Common, ability: "Each scored card adds 14 points after the hand multiplier.", active: false, effect: { kind: "score-add", amount: 14 } },
    rippletail: { name: "Rippletail", rarity: Rarity.Common, ability: "Activate to lower this round's quota by 100, then the next two by 50 and 10. Vanishes afterward.", active: true, effect: { kind: "quota-reduction" } },
    sootsqueak: { name: "Sootsqueak", rarity: Rarity.Common, ability: "Activate to discard one selected card for free once per round.", active: true, effect: { kind: "free-discard" } },
    shellbit: { name: "Shellbit", rarity: Rarity.Common, ability: "Adds 30 chips to each spade played.", active: false, effect: { kind: "chip-bonus", match: { suit: "♠" }, amount: 30 } },
    acornip: { name: "Acornip", rarity: Rarity.Common, ability: "Adds 30 chips to each club played.", active: false, effect: { kind: "chip-bonus", match: { suit: "♣" }, amount: 30 } },
    drizzletoad: { name: "Drizzletoad", rarity: Rarity.Common, ability: "Adds 30 chips to each diamond played.", active: false, effect: { kind: "chip-bonus", match: { suit: "♦" }, amount: 30 } },
    snugglemole: { name: "Snugglemole", rarity: Rarity.Common, ability: "Adds 30 chips to each heart played.", active: false, effect: { kind: "chip-bonus", match: { suit: "♥" }, amount: 30 } },
    lichenling: { name: "Lichenling", rarity: Rarity.Common, ability: "Adds 30 chips to each face card played.", active: false, effect: { kind: "chip-bonus", match: { rank: "face" }, amount: 30 } },
    daisydot: { name: "Daisydot", rarity: Rarity.Common, ability: "Adds 30 chips to each ace played.", active: false, effect: { kind: "chip-bonus", match: { rank: "A" }, amount: 30 } },
    cloverhop: { name: "Cloverhop", rarity: Rarity.Common, ability: "Adds 3 random clubs to your deck for the run.", active: false, effect: { kind: "add-deck-cards", suit: "♣", count: 3 } },
    spriggle: { name: "Spriggle", rarity: Rarity.Common, ability: "Adds 3 random spades to your deck for the run.", active: false, effect: { kind: "add-deck-cards", suit: "♠", count: 3 } },
    fuzzlet: { name: "Fuzzlet", rarity: Rarity.Common, ability: "Adds 3 random hearts to your deck for the run.", active: false, effect: { kind: "add-deck-cards", suit: "♥", count: 3 } },
    pebblepup: { name: "Pebblepup", rarity: Rarity.Common, ability: "Adds 3 random diamonds to your deck for the run.", active: false, effect: { kind: "add-deck-cards", suit: "♦", count: 3 } },
    coinling: { name: "Coinling", rarity: Rarity.Uncommon, ability: "Multiplies the final hand score by 1.2, rounded down.", active: false, effect: { kind: "score-multiplier", multiplier: 1.2 } },
    saffronnewt: { name: "Saffronnewt", rarity: Rarity.Uncommon, ability: "Each scoring spade adds 5 mult.", active: false, effect: { kind: "mult-bonus", match: { suit: "♠" }, amount: 5 } },
    willowisp: { name: "Willowisp", rarity: Rarity.Uncommon, ability: "Each scoring club adds 5 mult.", active: false, effect: { kind: "mult-bonus", match: { suit: "♣" }, amount: 5 } },
    glintscale: { name: "Glintscale", rarity: Rarity.Uncommon, ability: "Each scoring diamond adds 5 mult.", active: false, effect: { kind: "mult-bonus", match: { suit: "♦" }, amount: 5 } },
    petaldrift: { name: "Petaldrift", rarity: Rarity.Uncommon, ability: "Each scoring heart adds 5 mult.", active: false, effect: { kind: "mult-bonus", match: { suit: "♥" }, amount: 5 } },
    cindermink: { name: "Cindermink", rarity: Rarity.Uncommon, ability: "Each scoring face card adds 5 mult.", active: false, effect: { kind: "mult-bonus", match: { rank: "face" }, amount: 5 } },
    runnelotter: { name: "Runnelotter", rarity: Rarity.Uncommon, ability: "Each scoring ace adds 5 mult.", active: false, effect: { kind: "mult-bonus", match: { rank: "A" }, amount: 5 } },
    crestbeak: { name: "Crestbeak", rarity: Rarity.Uncommon, ability: "Each scoring spade contributes double its chip value.", active: false, effect: { kind: "double-chips", match: { suit: "♠" } } },
    marbleback: { name: "Marbleback", rarity: Rarity.Uncommon, ability: "Each scoring club contributes double its chip value.", active: false, effect: { kind: "double-chips", match: { suit: "♣" } } },
    lanternmidge: { name: "Lanternmidge", rarity: Rarity.Uncommon, ability: "Each scoring diamond contributes double its chip value.", active: false, effect: { kind: "double-chips", match: { suit: "♦" } } },
    nectaroo: { name: "Nectaroo", rarity: Rarity.Uncommon, ability: "Each scoring heart contributes double its chip value.", active: false, effect: { kind: "double-chips", match: { suit: "♥" } } },
    whisperwing: { name: "Whisperwing", rarity: Rarity.Uncommon, ability: "Each scoring face card contributes double its chip value.", active: false, effect: { kind: "double-chips", match: { rank: "face" } } },
    tidepincer: { name: "Tidepincer", rarity: Rarity.Uncommon, ability: "Each scoring ace contributes double its chip value.", active: false, effect: { kind: "double-chips", match: { rank: "A" } } },
} as const satisfies Record<string, PowerDefinition>;
export type PainiataroPowerKey = keyof typeof PAINIATARO_POWER_DEFINITIONS;
export const PAINIATARO_POWER_CARDS = Object.fromEntries(
    Object.entries(PAINIATARO_POWER_DEFINITIONS).map(([key, { effect: _effect, ...card }]) => [key, card]),
) as {
    [Key in PainiataroPowerKey]: Omit<(typeof PAINIATARO_POWER_DEFINITIONS)[Key], "effect">
};
export type PainiataroPower = { key: PainiataroPowerKey; rippleRound?: number; usedRound?: number };
export type PainiataroBossKind =
    | "short-hands"
    | "no-discards"
    | "small-hand"
    | "large-hand"
    | "one-color"
    | "face-ban"
    | "one-hand"
    | "one-discard"
    | "no-pairs"
    | "half-score"
    | "no-high-card"
    | "face-tax"
    | "ace-tax"
    | "red-penalty";
export type PainiataroBossDifficulty = "Easy" | "Medium" | "Hard";
export interface PainiataroBoss {
    kind: PainiataroBossKind;
    name: string;
    description: string;
    difficulty?: PainiataroBossDifficulty;
    reward?: number;
}
const PAINIATARO_BOSS_REWARDS: Record<PainiataroBossDifficulty, number> = {
    Easy: 0.02, Medium: PAINIATARO_BOSS_REWARD, Hard: 0.2,
};
const PAINIATARO_BOSSES: readonly (PainiataroBoss & { difficulty: PainiataroBossDifficulty })[] = [
    { kind: "short-hands", name: "The Hourglass", description: "Only 2 scored hands are available this round.", difficulty: "Medium" },
    { kind: "no-discards", name: "The Lockbox", description: "Normal discards are disabled this round.", difficulty: "Medium" },
    { kind: "small-hand", name: "The Gatekeeper", description: "You may score at most 4 selected cards per hand.", difficulty: "Medium" },
    { kind: "large-hand", name: "The Architect", description: "You must score at least 3 selected cards per hand.", difficulty: "Easy" },
    { kind: "one-color", name: "The Splitter", description: "All selected cards must have the same suit color.", difficulty: "Hard" },
    { kind: "half-score", name: "The Judge", description: "All hands score 50% fewer points.", difficulty: "Hard" },
    { kind: "face-ban", name: "The Mute", description: "Face cards cannot be selected for a scored hand.", difficulty: "Medium" },
    { kind: "one-hand", name: "The Miser", description: "You only get 1 scored hand this round.", difficulty: "Hard" },
    { kind: "one-discard", name: "The Hoarder", description: "Only 1 normal discard is available this round.", difficulty: "Easy" },
    { kind: "no-pairs", name: "The Divider", description: "Pair and Two Pair hands score 0 points.", difficulty: "Hard" },
    { kind: "face-tax", name: "The Tithe", description: "Face cards contribute half their normal chip value.", difficulty: "Easy" },
    { kind: "ace-tax", name: "The Usurper", description: "Aces contribute half their normal chip value.", difficulty: "Easy" },
    { kind: "red-penalty", name: "The Crimson", description: "Hearts and diamonds contribute 25% fewer chips.", difficulty: "Easy" },
];

export function painiataroBossOffer(boss: PainiataroBoss): PainiataroBoss {
    const difficulty = boss.difficulty
        ?? PAINIATARO_BOSSES.find(option => option.kind === boss.kind)?.difficulty
        ?? "Medium";
    return { ...boss, difficulty, reward: boss.reward ?? PAINIATARO_BOSS_REWARDS[difficulty] };
}
function isPainiataroPowerKey(value: unknown): value is PainiataroPowerKey {
    return typeof value === "string" && Object.hasOwn(PAINIATARO_POWER_CARDS, value);
}
const POWER_COSTS: Record<Rarity, number> = {
    [Rarity.Common]: 5, [Rarity.Uncommon]: 10, [Rarity.Rare]: 15,
    [Rarity.Epic]: 20, [Rarity.Legendary]: 25, [Rarity.Mythic]: 35, [Rarity.Eternal]: 45,
};
const SUIT_COLORS: Record<PainiataroSuit, string> = {
    "♠": "black", "♥": "red", "♦": "orange", "♣": "green",
};
const POWER_SHOP_WEIGHTS: Readonly<Record<Rarity, number>> = {
    [Rarity.Common]: 3, [Rarity.Uncommon]: 1,
    [Rarity.Rare]: 0, [Rarity.Epic]: 0, [Rarity.Legendary]: 0,
    [Rarity.Mythic]: 0, [Rarity.Eternal]: 0,
};
export type PainiataroHandName =
    | "High Card"
    | "Pair"
    | "Two Pair"
    | "Three of a Kind"
    | "Straight"
    | "Flush"
    | "Full House"
    | "Four of a Kind"
    | "Straight Flush"
    | "Royal Flush";

export interface PainiataroScore {
    name: PainiataroHandName;
    score: number;
    cardTotal: number;
    scoringCards: PainiataroCard[];
}

export interface PainiataroState {
    bet: number;
    betaBalance: number;
    round: number;
    quota: number;
    quotaMultiplier: number;
    prizeMultiplier: number;
    roundScore: number;
    turnsUsed: number;
    discardsUsed: number;
    hand: PainiataroCard[];
    deck: PainiataroCard[];
    deckCards?: PainiataroCard[];
    discarded: PainiataroCard[];
    phase: "playing" | "round-cleared" | "checkpoint" | "boss-select" | "cashed-out" | "lost" | "forfeited";
    lastScore?: PainiataroScore;
    lastCards?: PainiataroCard[];
    lastAction?: "score" | "discard";
    powers?: PainiataroPower[];
    pelts?: PainiataroPowerKey[];
    peltRippleRounds?: number[];
    peltRippleUsed?: boolean;
    peltUsed?: boolean;
    peltUsedRound?: number;
    peltUsesUsed?: number;
    powerOffers?: PainiataroPowerKey[];
    shopResolved?: boolean;
    powerSpent?: number;
    extraCards?: PainiataroCard[];
    baseQuota?: number;
    boss?: PainiataroBoss | null;
    bossOffers?: PainiataroBoss[];
}

const CARD_VALUES: Record<PainiataroRank, number> = {
    A: 11,
    "2": 2,
    "3": 3,
    "4": 4,
    "5": 5,
    "6": 6,
    "7": 7,
    "8": 8,
    "9": 9,
    "10": 10,
    J: 10,
    Q: 11,
    K: 12,
};

const STRAIGHT_VALUES: Record<PainiataroRank, number> = {
    A: 14,
    "2": 2,
    "3": 3,
    "4": 4,
    "5": 5,
    "6": 6,
    "7": 7,
    "8": 8,
    "9": 9,
    "10": 10,
    J: 11,
    Q: 12,
    K: 13,
};

const HAND_FORMULAS: Record<PainiataroHandName, { base: number; multiplier: number }> = {
    "High Card": { base: 5, multiplier: 1 },
    Pair: { base: 10, multiplier: 2 },
    "Two Pair": { base: 20, multiplier: 3 },
    "Three of a Kind": { base: 30, multiplier: 4 },
    Straight: { base: 40, multiplier: 5 },
    Flush: { base: 50, multiplier: 6 },
    "Full House": { base: 60, multiplier: 7 },
    "Four of a Kind": { base: 70, multiplier: 8 },
    "Straight Flush": { base: 80, multiplier: 9 },
    "Royal Flush": { base: 100, multiplier: 9 },
};

export function painiataroCardValue(card: PainiataroCard): number {
    return CARD_VALUES[card.rank];
}

function powerMatchesCard(match: PowerCardMatch, card: PainiataroCard): boolean {
    if ("suit" in match) return card.suit === match.suit;
    return match.rank === "face"
        ? ["J", "Q", "K"].includes(card.rank)
        : card.rank === match.rank;
}

function powerChipBonus(card: PainiataroCard, powers: readonly PainiataroPower[]): number {
    return powers.reduce((bonus, power) => {
        const effect = PAINIATARO_POWER_DEFINITIONS[power.key].effect;
        return bonus + (effect.kind === "chip-bonus" && powerMatchesCard(effect.match, card)
            ? effect.amount : 0);
    }, 0);
}

function powerDoublesChips(card: PainiataroCard, powers: readonly PainiataroPower[]): boolean {
    return powers.some(power => {
        const effect = PAINIATARO_POWER_DEFINITIONS[power.key].effect;
        return effect.kind === "double-chips" && powerMatchesCard(effect.match, card);
    });
}

function powerMultBonus(scoringCards: readonly PainiataroCard[], powers: readonly PainiataroPower[]): number {
    return scoringCards.reduce((total, card) => total + powers.reduce((bonus, power) => {
        const effect = PAINIATARO_POWER_DEFINITIONS[power.key].effect;
        return bonus + (effect.kind === "mult-bonus" && powerMatchesCard(effect.match, card)
            ? effect.amount : 0);
    }, 0), 0);
}

export function scorePainiataroCards(
    cards: PainiataroCard[],
    powers: readonly PainiataroPower[] = [],
    boss: PainiataroBoss | null = null,
): PainiataroScore {
    if (cards.length < 1 || cards.length > 5) {
        throw new Error("Select between 1 and 5 cards");
    }
    const counts = new Map<PainiataroRank, number>();
    for (const card of cards) {
        counts.set(card.rank, (counts.get(card.rank) ?? 0) + 1);
    }
    const grouped = [...counts.values()].sort((a, b) => b - a);
    const sortedRanks = cards
        .map((card) => STRAIGHT_VALUES[card.rank])
        .sort((a, b) => a - b);
    const highStraight =
        cards.length === 5 &&
        new Set(sortedRanks).size === 5 &&
        sortedRanks.every((rank, index) => index === 0 || rank === sortedRanks[index - 1] + 1);
    const lowAceRanks = cards
        .map((card) => card.rank === "A" ? 1 : STRAIGHT_VALUES[card.rank])
        .sort((a, b) => a - b);
    const lowAceStraight =
        cards.length === 5 &&
        new Set(lowAceRanks).size === 5 &&
        lowAceRanks.every((rank, index) => index === 0 || rank === lowAceRanks[index - 1] + 1);
    const straight = highStraight || lowAceStraight;
    const flush = cards.length === 5 && new Set(cards.map((card) => card.suit)).size === 1;
    const royal =
        flush &&
        highStraight &&
        sortedRanks.join(",") === "10,11,12,13,14";

    let name: PainiataroHandName;
    if (royal) name = "Royal Flush";
    else if (straight && flush) name = "Straight Flush";
    else if (grouped[0] === 4) name = "Four of a Kind";
    else if (grouped[0] === 3 && grouped[1] === 2) name = "Full House";
    else if (flush) name = "Flush";
    else if (straight) name = "Straight";
    else if (grouped[0] === 3) name = "Three of a Kind";
    else if (grouped[0] === 2 && grouped[1] === 2) name = "Two Pair";
    else if (grouped[0] === 2) name = "Pair";
    else name = "High Card";

    const formula = HAND_FORMULAS[name];
    let scoringCards = cards;
    if (name === "High Card") {
        scoringCards = [[...cards].sort((a, b) =>
            painiataroCardValue(b) - painiataroCardValue(a))[0]];
    } else if (name === "Pair") {
        const pairRank = [...counts].find(([, count]) => count === 2)?.[0];
        scoringCards = cards.filter(card => card.rank === pairRank);
    } else if (name === "Two Pair") {
        const pairRanks = new Set([...counts]
            .filter(([, count]) => count === 2)
            .map(([rank]) => rank));
        scoringCards = cards.filter(card => pairRanks.has(card.rank));
    } else if (name === "Three of a Kind") {
        const threeRank = [...counts].find(([, count]) => count === 3)?.[0];
        scoringCards = cards.filter(card => card.rank === threeRank);
    } else if (name === "Four of a Kind") {
        const fourRank = [...counts].find(([, count]) => count === 4)?.[0];
        scoringCards = cards.filter(card => card.rank === fourRank);
    }
    const cardTotal = scoringCards.reduce((sum, card) => {
        let value = lowAceStraight && card.rank === "A" ? 1 : painiataroCardValue(card);
        if (boss?.kind === "face-tax" && ["J", "Q", "K"].includes(card.rank)) value = Math.floor(value / 2);
        if (boss?.kind === "ace-tax" && card.rank === "A") value = Math.floor(value / 2);
        if (boss?.kind === "red-penalty" && ["♥", "♦"].includes(card.suit)) value = Math.floor(value * 0.75);
        return sum + (value + powerChipBonus(card, powers)) * (powerDoublesChips(card, powers) ? 2 : 1);
    }, 0);
    const totalMultiplier = formula.multiplier + powerMultBonus(scoringCards, powers);
    const blocked = (name === "High Card" && boss?.kind === "no-high-card")
        || ((name === "Pair" || name === "Two Pair") && boss?.kind === "no-pairs");
    let score = blocked
        ? 0
        : (formula.base + cardTotal) * totalMultiplier
        + powers.reduce((bonus, power) => {
            const effect = PAINIATARO_POWER_DEFINITIONS[power.key].effect;
            return bonus + (effect.kind === "score-add" ? scoringCards.length * effect.amount : 0);
        }, 0);
    for (const power of powers) {
        const effect = PAINIATARO_POWER_DEFINITIONS[power.key].effect;
        if (effect.kind === "score-multiplier") score = Math.floor(score * effect.multiplier);
    }
    if (boss?.kind === "half-score") score = Math.floor(score / 2);
    return {
        name,
        cardTotal,
        score,
        scoringCards,
    };
}

export function painiataroQuotaMultiplier(round: number): number {
    return Number((1.05 + Math.floor((round - 1) / 3) * 0.005).toFixed(12));
}

export function painiataroPrizeIncrement(quotaMultiplier: number): number {
    return Number((0.02 + 0.5 * (quotaMultiplier - 1.05)).toFixed(12));
}

function shufflePainiataroCards<T>(cards: T[]): T[] {
    const deck = [...cards];
    for (let index = deck.length - 1; index > 0; index--) {
        const swap = randomInt(index + 1);
        [deck[index], deck[swap]] = [deck[swap], deck[index]];
    }
    return deck;
}

export function createPainiataroDeck(): PainiataroCard[] {
    return shufflePainiataroCards(PAINIATARO_SUITS.flatMap((suit) =>
        PAINIATARO_RANKS.map((rank) => ({ id: `${rank}${suit}`, rank, suit })),
    ));
}

function dealRound(state: PainiataroState): void {
    state.deck = shufflePainiataroCards([...createPainiataroDeck(), ...(state.extraCards ?? [])]);
    state.deckCards = [...state.deck];
    state.hand = state.deck.splice(0, PAINIATARO_HAND_SIZE);
    state.discarded = [];
    state.roundScore = 0;
    state.turnsUsed = 0;
    state.discardsUsed = 0;
    state.lastAction = undefined;
    state.lastScore = undefined;
}

function updateRound(state: PainiataroState): void {
    state.quotaMultiplier = painiataroQuotaMultiplier(state.round);
    state.prizeMultiplier = Number((
        state.prizeMultiplier + painiataroPrizeIncrement(state.quotaMultiplier)
    ).toFixed(12));
    if (state.round > 1) state.baseQuota = Math.round((state.baseQuota ?? state.quota) * state.quotaMultiplier);
    else state.baseQuota = state.quota;
    state.boss = null;
    state.bossOffers = state.round % 3 === 0
        ? shufflePainiataroCards([...PAINIATARO_BOSSES]).slice(0, 2).map(painiataroBossOffer)
        : undefined;
    state.powers = (state.powers ?? []).filter(power =>
        power.key !== "rippletail" || power.rippleRound === undefined || state.round - power.rippleRound < 3);
    state.peltRippleRounds = (state.peltRippleRounds ?? []).filter(round => state.round - round < 3);
    if (state.bossOffers) {
        state.phase = "boss-select";
        state.quota = Math.max(0, Math.ceil(state.baseQuota * PAINIATARO_BOSS_QUOTA_MULTIPLIER)
            - rippleDiscount(state));
        state.hand = [];
        state.deck = [];
        state.deckCards = [];
        state.roundScore = 0;
        state.turnsUsed = 0;
        state.discardsUsed = 0;
        return;
    }
    state.quota = Math.max(0, Math.ceil(state.baseQuota * (state.boss ? PAINIATARO_BOSS_QUOTA_MULTIPLIER : 1))
        - rippleDiscount(state));
    dealRound(state);
}

export function choosePainiataroBoss(state: PainiataroState, kind: unknown): void {
    if (state.phase !== "boss-select" || !state.bossOffers) throw new Error("No boss choice is available");
    const boss = state.bossOffers.find(option => option.kind === kind);
    if (!boss) throw new Error("Choose one of the offered bosses");
    state.boss = painiataroBossOffer(boss);
    state.bossOffers = undefined;
    state.phase = "playing";
    dealRound(state);
}

function rippleDiscount(state: PainiataroState): number {
    const ripple = state.powers?.find(power => power.key === "rippletail" && power.rippleRound !== undefined);
    const peltRound = state.peltRippleRounds?.find(round => state.round >= round && state.round - round < 3);
    const activeRound = ripple?.rippleRound ?? peltRound;
    if (activeRound === undefined) return 0;
    const peltCount = (state.pelts ?? []).filter(key => key === "rippletail").length;
    const copies = ripple?.rippleRound === undefined ? peltCount : 1 + peltCount;
    return ([100, 50, 10][state.round - activeRound] ?? 0) * copies;
}

export function painiataroNextQuota(state: PainiataroState): number {
    const next = { ...state, round: state.round + 1 };
    const base = Math.round((state.baseQuota ?? state.quota) * painiataroQuotaMultiplier(state.round + 1));
    const bossMultiplier = next.round % 3 === 0 ? PAINIATARO_BOSS_QUOTA_MULTIPLIER : 1;
    return Math.max(0, Math.ceil(base * bossMultiplier) - rippleDiscount(next));
}

export function painiataroTurnsPerRound(state: PainiataroState): number {
    return state.boss?.kind === "one-hand" ? 1
        : state.boss?.kind === "short-hands" ? 2 : PAINIATARO_TURNS_PER_ROUND;
}

export function painiataroDiscardsPerRound(state: PainiataroState): number {
    return state.boss?.kind === "no-discards" ? 0
        : state.boss?.kind === "one-discard" ? 1 : PAINIATARO_DISCARDS_PER_ROUND;
}

export function painiataroMaxSelectedCards(state: PainiataroState): number {
    return state.boss?.kind === "small-hand" ? 4 : 5;
}

export function painiataroMinSelectedCards(state: PainiataroState): number {
    return state.boss?.kind === "large-hand" ? 3 : 1;
}

export function painiataroSkinAvailable(state: PainiataroState): boolean {
    return state.round >= 30 && !state.peltUsed
        && ["playing", "round-cleared", "checkpoint", "boss-select"].includes(state.phase)
        && (state.powers?.length ?? 0) > 0;
}

export function painiataroSkinCost(state: PainiataroState): number {
    return Math.ceil(painiataroPayout(state) / 2);
}

function extraCardsForPower(key: PainiataroPowerKey, startIndex: number): PainiataroCard[] {
    const effect = PAINIATARO_POWER_DEFINITIONS[key].effect;
    if (effect.kind !== "add-deck-cards") return [];
    return Array.from({ length: effect.count }, (_, index) => ({
        id: `extra-${startIndex + index}`,
        rank: PAINIATARO_RANKS[randomInt(PAINIATARO_RANKS.length)],
        suit: effect.suit,
    }));
}

export function skinPainiataroPower(state: PainiataroState, key: unknown): void {
    if (!painiataroSkinAvailable(state)) {
        throw new Error("Skinning is available once per run from round 30 while you own a companion");
    }
    const power = state.powers?.find(power => power.key === key);
    if (!isPainiataroPowerKey(key) || !power) {
        throw new Error("Choose one of your owned companion cards");
    }
    const pot = painiataroPayout(state);
    const cost = painiataroSkinCost(state);
    if (!Number.isSafeInteger(pot) || !Number.isSafeInteger(cost) || cost <= 0
        || !Number.isSafeInteger((state.powerSpent ?? 0) + cost) || cost > pot) {
        throw new Error("The skinning cost cannot be settled safely");
    }
    const previousDiscount = rippleDiscount(state);
    state.powerSpent = (state.powerSpent ?? 0) + cost;
    state.pelts ??= [];
    state.pelts.push(key);
    if (key === "rippletail" && power.rippleRound !== undefined) {
        state.peltRippleRounds ??= [];
        state.peltRippleRounds.push(power.rippleRound);
        state.peltRippleUsed = true;
    }
    state.powers = (state.powers ?? []).filter(power => power.key !== key);
    state.peltUsed = true;
    const added = extraCardsForPower(key, state.extraCards?.length ?? 0);
    if (added.length) {
        state.extraCards ??= [];
        state.extraCards.push(...added);
        if (state.phase === "playing") {
            const deckCards = state.deckCards ?? [...state.hand, ...state.deck, ...state.discarded];
            state.deck = shufflePainiataroCards([...state.deck, ...added]);
            state.deckCards = [...deckCards, ...added];
        }
    }
    if (state.phase === "playing") {
        state.quota = Math.max(0, state.quota - (rippleDiscount(state) - previousDiscount));
        if (state.roundScore >= state.quota) finishPainiataroRound(state);
    }
}

export function painiataroPowerCost(state: PainiataroState, key: PainiataroPowerKey): number {
    const pot = painiataroPayout(state);
    const percent = POWER_COSTS[PAINIATARO_POWER_CARDS[key].rarity];
    return Math.floor(pot / 100) * percent + Math.ceil((pot % 100) * percent / 100);
}

export function preparePainiataroShop(state: PainiataroState): void {
    if (state.phase !== "checkpoint" || state.powerOffers !== undefined) return;
    const owned = new Set([
        ...(state.powers ?? []).map(power => power.key),
        ...(state.pelts ?? []),
    ]);
    const available = (Object.keys(PAINIATARO_POWER_CARDS) as PainiataroPowerKey[]).filter(key => !owned.has(key));
    const offers: PainiataroPowerKey[] = [];
    while (offers.length < Math.min(3, available.length)) {
        const totalWeight = available.reduce((sum, key) =>
            sum + POWER_SHOP_WEIGHTS[PAINIATARO_POWER_CARDS[key].rarity], 0);
        let roll = randomInt(totalWeight);
        const choice = available.find(key => {
            roll -= POWER_SHOP_WEIGHTS[PAINIATARO_POWER_CARDS[key].rarity];
            return roll < 0;
        });
        if (!choice) throw new Error("Could not select a power card offer");
        offers.push(choice);
        available.splice(available.indexOf(choice), 1);
    }
    state.powerOffers = offers;
    state.shopResolved = false;
}

export function buyPainiataroPower(state: PainiataroState, key: unknown, replaceSlot: unknown): void {
    if (state.phase !== "checkpoint" || state.shopResolved) throw new Error("The power card shop is not open");
    preparePainiataroShop(state);
    if (!isPainiataroPowerKey(key) || !state.powerOffers?.includes(key)) throw new Error("Choose an offered power card");
    const powerKey = key;
    const powers = state.powers ?? [];
    if (powers.length >= 5 && (!Number.isInteger(replaceSlot) || typeof replaceSlot !== "number" || replaceSlot < 0 || replaceSlot >= powers.length)) {
        throw new Error("Choose a power card slot to replace");
    }
    const pot = painiataroPayout(state);
    const cost = painiataroPowerCost(state, powerKey);
    if (!Number.isSafeInteger(pot) || !Number.isSafeInteger(cost) ||
        !Number.isSafeInteger((state.powerSpent ?? 0) + cost) || cost > pot) {
        throw new Error("The power card cost cannot be settled safely");
    }
    state.powerSpent = (state.powerSpent ?? 0) + cost;
    if (powers.length >= 5 && typeof replaceSlot === "number") powers[replaceSlot] = { key: powerKey };
    else powers.push({ key: powerKey });
    state.powers = powers;
    const added = extraCardsForPower(powerKey, state.extraCards?.length ?? 0);
    if (added.length) {
        state.extraCards ??= [];
        state.extraCards.push(...added);
    }
    state.shopResolved = true;
}

export function skipPainiataroShop(state: PainiataroState): void {
    if (state.phase !== "checkpoint" || state.shopResolved || (state.powers?.length ?? 0) < 5) {
        throw new Error("You can only skip when all five power slots are full");
    }
    state.shopResolved = true;
}

export function createPainiataroRun(bet: number, betaBalance: number): PainiataroState {
    const state: PainiataroState = {
        bet,
        betaBalance,
        round: 1,
        quota: PAINIATARO_STARTING_QUOTA,
        quotaMultiplier: 1.05,
        prizeMultiplier: 1.05,
        roundScore: 0,
        turnsUsed: 0,
        discardsUsed: 0,
        hand: [],
        deck: [],
        discarded: [],
        phase: "playing",
    };
    updateRound(state);
    return state;
}

function selectedCards(state: PainiataroState, cardIds: unknown, action: "score" | "discard"): PainiataroCard[] {
    const maxCards = painiataroMaxSelectedCards(state);
    const minCards = painiataroMinSelectedCards(state);
    if (
        !Array.isArray(cardIds) ||
        cardIds.length < minCards ||
        cardIds.length > maxCards ||
        cardIds.some((id) => typeof id !== "string") ||
        new Set(cardIds).size !== cardIds.length
    ) {
        throw new Error(`Select between ${minCards} and ${maxCards} different cards`);
    }
    const selected = cardIds.map((id) => state.hand.find((card) => card.id === id));
    if (selected.some((card) => card === undefined)) {
        throw new Error("One or more selected cards are not in your hand");
    }
    const result = selected as PainiataroCard[];
    if (state.boss?.kind === "one-color" && new Set(result.map(card =>
        SUIT_COLORS[card.suit])).size > 1) {
        throw new Error("The Splitter requires all selected cards to be the same color");
    }
    if (action === "score" && state.boss?.kind === "face-ban"
        && result.some(card => ["J", "Q", "K"].includes(card.rank))) {
        throw new Error("The Mute does not allow face cards in a scored hand");
    }
    return result;
}

function finishPainiataroRound(state: PainiataroState): void {
    state.powers = (state.powers ?? []).filter(power =>
        power.key !== "rippletail" || power.rippleRound === undefined || state.round - power.rippleRound < 2);
    state.peltRippleRounds = (state.peltRippleRounds ?? []).filter(round => state.round - round < 2);
    if (state.boss) {
        state.prizeMultiplier = Number((state.prizeMultiplier + (state.boss.reward ?? PAINIATARO_BOSS_REWARD)).toFixed(12));
    }
    state.phase = state.round % 3 === 0 ? "checkpoint" : "round-cleared";
    preparePainiataroShop(state);
}

export function playPainiataroTurn(
    state: PainiataroState,
    action: "score" | "discard",
    cardIds: unknown,
    freeDiscard = false,
): void {
    if (state.phase !== "playing") {
        throw new Error("The round is not active");
    }
    state.discardsUsed ??= 0;
    if (freeDiscard && (action !== "discard" || !Array.isArray(cardIds) || cardIds.length !== 1)) {
        throw new Error("Select exactly one card for Sootsqueak");
    }
    const discardsPerRound = painiataroDiscardsPerRound(state);
    if (action === "discard" && !freeDiscard && state.discardsUsed >= discardsPerRound) {
        throw new Error(`You can only discard ${discardsPerRound} times per round`);
    }
    const selected = selectedCards(state, cardIds, action);
    const ids = new Set(selected.map((card) => card.id));
    state.hand = state.hand.filter((card) => !ids.has(card.id));
    state.lastAction = action;
    state.lastScore = undefined;

    if (action === "score") {
        state.turnsUsed++;
        const scoringPowers = [
            ...(state.powers ?? []),
            ...(state.pelts ?? []).map(key => ({ key })),
        ];
        state.lastScore = scorePainiataroCards(selected, scoringPowers, state.boss);
        state.lastCards = selected;
        state.roundScore += state.lastScore.score;
    } else {
        if (!freeDiscard) state.discardsUsed++;
        state.discarded.push(...selected);
    }

    state.hand.push(...state.deck.splice(0, PAINIATARO_HAND_SIZE - state.hand.length));
    if (state.hand.length < PAINIATARO_HAND_SIZE && state.discarded.length > 0) {
        state.deck = shufflePainiataroCards(state.discarded);
        state.discarded = [];
        state.hand.push(...state.deck.splice(0, PAINIATARO_HAND_SIZE - state.hand.length));
    }
    if (state.roundScore >= state.quota) {
        finishPainiataroRound(state);
    } else if (state.turnsUsed >= painiataroTurnsPerRound(state)) {
        state.phase = "lost";
    }
}

export function activatePainiataroPower(state: PainiataroState, key: unknown, cardIds: unknown): void {
    if (state.phase !== "playing") throw new Error("The round is not active");
    const power = state.powers?.find(entry => entry.key === key);
    const peltCount = (state.pelts ?? []).filter(pelt => pelt === key).length;
    if (!power && !peltCount) throw new Error("You do not own that power card");
    if (!isPainiataroPowerKey(key)) throw new Error("This power card is passive");
    const effect = PAINIATARO_POWER_DEFINITIONS[key].effect;
    if (effect.kind === "free-discard") {
        const peltUsesThisRound = state.peltUsedRound === state.round ? state.peltUsesUsed ?? 0 : 0;
        if ((!power || power.usedRound === state.round) && peltUsesThisRound >= peltCount) {
            throw new Error("Sootsqueak has already been used this round");
        }
        playPainiataroTurn(state, "discard", cardIds, true);
        if (power && power.usedRound !== state.round) {
            power.usedRound = state.round;
        } else {
            state.peltUsedRound = state.round;
            state.peltUsesUsed = peltUsesThisRound + 1;
        }
    } else if (effect.kind === "quota-reduction") {
        if (power?.rippleRound !== undefined || state.peltRippleUsed) {
            throw new Error("Rippletail is already active");
        }
        if (peltCount) state.peltRippleUsed = true;
        if (power) power.rippleRound = state.round;
        else {
            state.peltRippleRounds ??= [];
            state.peltRippleRounds.push(state.round);
        }
        state.baseQuota ??= state.quota;
        state.quota = Math.max(0, state.baseQuota - rippleDiscount(state));
        if (state.roundScore >= state.quota) {
            finishPainiataroRound(state);
        }
    } else {
        throw new Error("This power card is passive");
    }
}

export function continuePainiataroRun(state: PainiataroState): void {
    if (state.phase !== "checkpoint" && state.phase !== "round-cleared") {
        throw new Error("You can only continue after clearing a quota");
    }
    if (state.phase === "checkpoint" && !state.shopResolved) throw new Error("Choose a power card before continuing");
    state.round++;
    state.phase = "playing";
    state.powerOffers = undefined;
    state.shopResolved = undefined;
    updateRound(state);
}

export function painiataroPayout(state: PainiataroState): number {
    return Math.max(0, Math.round(state.bet * state.prizeMultiplier) - (state.powerSpent ?? 0));
}
