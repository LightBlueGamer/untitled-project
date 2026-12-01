import { bestHand, compareScores, rankValue, type PokerCard } from "./pokerHands.js";

export type LearningStreet = "preflop" | "flop" | "turn" | "river";
export type LearningMove = "fold" | "call" | "raise";
export type HandBand = "weak" | "medium" | "strong";
export type LearningSpeed = "fast" | "normal" | "slow";
export interface Observation {
    street: LearningStreet;
    move: LearningMove;
    facing: boolean;
    large: boolean;
    /** The raise was at least the size of the pot. */
    overbet?: boolean;
    /** The player was facing Prestigious's raise over their own raise on this street. */
    reraised?: boolean;
    /** How quickly the player acted. */
    speed?: LearningSpeed;
}
export interface Counts { actions: number; folds: number; calls: number; raises: number }
export interface ShowdownCounts { weak: Counts; medium: Counts; strong: Counts }
export interface ContextLearning {
    actions: Record<string, Counts>;
    showdowns: Record<string, ShowdownCounts>;
    /** Hand strength after the hand, by how quickly the player acted (any action). */
    timing?: Record<string, ShowdownCounts>;
    handClasses?: Record<string, Partial<Record<HandBand, Record<string, Counts>>>>;
}
export interface LearningProfile {
    actions: number;
    raises: number;
    calls: number;
    folds: number;
    context?: ContextLearning;
    /** The same learning, fading by RECENT_DECAY every hand, so the player's latest style counts extra. */
    recent?: ContextLearning;
}

/** How much of the recent memory survives each completed hand. */
export const RECENT_DECAY = 0.85;
/** Recent play counts this many times on top of the all-time record. */
const RECENT_WEIGHT = 2;
const SHARED_WEIGHT = 0.1;
const CLASS_PRIOR = 1000;

const counts = (): Counts => ({ actions: 0, folds: 0, calls: 0, raises: 0 });
const streetLengths: Record<LearningStreet, number> = { preflop: 0, flop: 3, turn: 4, river: 5 };
export const contextKey = (street: LearningStreet, facing: boolean) => `${street}:${facing ? "facing" : "unopened"}`;
export const reraisedKey = (street: LearningStreet) => `${street}:reraised`;
export const showdownKey = (observation: Observation) =>
    `${contextKey(observation.street, observation.facing)}:${observation.overbet ? "overbet" : observation.large ? "large" : "small"}`;

export function holeHandClass(cards: PokerCard[]): string {
    const [high, low] = [...cards].sort((a, b) => rankValue(b.rank) - rankValue(a.rank));
    const label = (rank: string) => rank === "10" ? "T" : rank;
    if (high.rank === low.rank) return `${label(high.rank)}${label(low.rank)}`;
    return `${label(high.rank)}${label(low.rank)}${high.suit === low.suit ? "s" : "o"}`;
}

function increment(target: Counts, move: LearningMove) {
    target.actions++;
    target[move === "raise" ? "raises" : move === "fold" ? "folds" : "calls"]++;
}

function context(profile: LearningProfile): ContextLearning {
    return profile.context ??= { actions: {}, showdowns: {} };
}

const showdownCounts = (): ShowdownCounts => ({ weak: counts(), medium: counts(), strong: counts() });

/** Where to record: the all-time memory, plus the fading recent memory when `recent` is set (only for the player's own profile). */
function memories(profile: LearningProfile, recent: boolean): ContextLearning[] {
    return recent ? [context(profile), profile.recent ??= { actions: {}, showdowns: {} }] : [context(profile)];
}

export function recordAction(profile: LearningProfile, observation: Observation, { recent = false } = {}) {
    for (const data of memories(profile, recent)) {
        increment(data.actions[contextKey(observation.street, observation.facing)] ??= counts(), observation.move);
        if (observation.reraised) increment(data.actions[reraisedKey(observation.street)] ??= counts(), observation.move);
    }
}

/** Fades the recent memory after a hand, so it reflects roughly the last dozen hands. */
export function decayRecent(profile: LearningProfile) {
    const recent = profile.recent;
    if (!recent) return;
    const fade = (target: Counts) => {
        for (const key of ["actions", "folds", "calls", "raises"] as const) target[key] *= RECENT_DECAY;
    };
    for (const [key, entry] of Object.entries(recent.actions)) {
        fade(entry);
        if (entry.actions < 0.01) delete recent.actions[key];
    }
    for (const group of [recent.showdowns, recent.timing ?? {}]) {
        for (const [key, entry] of Object.entries(group)) {
            BANDS.forEach(band => fade(entry[band]));
            if (BANDS.every(band => entry[band].actions < 0.01)) delete group[key];
        }
    }
    const handClasses = recent.handClasses ?? {};
    for (const [key, bands] of Object.entries(handClasses)) {
        for (const band of BANDS) {
            const classes = bands[band];
            if (!classes) continue;
            for (const [label, entry] of Object.entries(classes)) {
                fade(entry);
                if (entry.actions < 0.01) delete classes[label];
            }
            if (!Object.keys(classes).length) delete bands[band];
        }
        if (!Object.keys(bands).length) delete handClasses[key];
    }
}

export function handBand(hole: PokerCard[], board: PokerCard[]): HandBand {
    if (board.length === 0) {
        const [a, b] = hole.map(card => rankValue(card.rank));
        if (a === b) return a >= 10 ? "strong" : "medium";
        return Math.min(a, b) >= 10 ? "medium" : "weak";
    }
    const score = bestHand([...hole, ...board]);
    if (board.length === 5 && compareScores(score, bestHand(board)) === 0) return "weak";
    return score[0] >= 2 ? "strong" : score[0] === 1 ? "medium" : "weak";
}

export function recordCompletedHand(
    profile: LearningProfile, observations: Observation[], hole: PokerCard[], board: PokerCard[], { recent = false } = {},
) {
    for (const data of memories(profile, recent)) {
        for (const observation of observations) {
            const band = handBand(hole, board.slice(0, streetLengths[observation.street]));
            increment((data.showdowns[showdownKey(observation)] ??= showdownCounts())[band], observation.move);
            if (observation.move !== "fold") {
                const byBand = (data.handClasses ??= {})[showdownKey(observation)] ??= {};
                const classes = byBand[band] ??= {};
                increment(classes[holeHandClass(hole)] ??= counts(), observation.move);
            }
            if (observation.speed) increment(((data.timing ??= {})[observation.speed] ??= showdownCounts())[band], observation.move);
        }
    }
}

const BANDS: HandBand[] = ["weak", "medium", "strong"];

/** The player's all-time counts plus their recent counts (weighted extra), plus a tenth of everyone's. */
function blended(
    player: LearningProfile | undefined, global: LearningProfile | undefined, pick: (data: ContextLearning) => Counts | undefined,
): Counts {
    const sources: [ContextLearning | undefined, number][] = [
        [player?.context, 1], [player?.recent, RECENT_WEIGHT], [global?.context, SHARED_WEIGHT],
    ];
    const total = counts();
    for (const [data, weight] of sources) {
        const entry = data && pick(data);
        if (!entry) continue;
        for (const key of ["actions", "folds", "calls", "raises"] as const) total[key] += entry[key] * weight;
    }
    return total;
}

const blendedShowdown = (
    player: LearningProfile | undefined, global: LearningProfile | undefined, pick: (data: ContextLearning) => ShowdownCounts | undefined,
) => Object.fromEntries(BANDS.map(band => [band, blended(player, global, data => pick(data)?.[band])])) as unknown as ShowdownCounts;

function defaultLikelihood(observation: Observation): Record<HandBand, number> | null {
    // Pot-sized and bigger bets are polarised: very strong hands or bluffs, rarely medium ones.
    if (observation.move === "raise" && observation.overbet) return { weak: 0.6, medium: 0.6, strong: 2.4 };
    if (observation.move === "raise") {
        return observation.large ? { weak: 0.4, medium: 1, strong: 2 } : { weak: 0.6, medium: 1, strong: 1.5 };
    }
    if (observation.move === "call") {
        return observation.facing ? { weak: 0.6, medium: 1.1, strong: 1.2 } : { weak: 1.1, medium: 1, strong: 0.6 };
    }
    return null;
}

/**
 * How much more likely each hand band is to take this action than a random hand, blending default
 * assumptions with hands the player revealed after earlier actions in the same context.
 * `base` is the share of each band among all hands the opponent could hold at that street.
 */
export function rangeLikelihood(
    player: LearningProfile | undefined, global: LearningProfile | undefined,
    observation: Observation, base: Record<HandBand, number>,
): Record<HandBand, number> | null {
    const prior = defaultLikelihood(observation);
    if (!prior) return null;
    const key = showdownKey(observation);
    const property = observation.move === "raise" ? "raises" : "calls";
    const revealed = blendedShowdown(player, global, data => data.showdowns[key]);
    const seen = BANDS.map(band => revealed[band][property]);
    const total = seen.reduce((sum, value) => sum + value, 0);
    const timing = timingLikelihood(player, observation);
    const result = {} as Record<HandBand, number>;
    BANDS.forEach((band, index) => {
        const learned = total > 0 && base[band] > 0 ? seen[index] / total / base[band] : prior[band];
        result[band] = Math.max(0.1, Math.min(8, (total * learned + 10 * prior[band]) / (total + 10) * (timing?.[band] ?? 1)));
    });
    return result;
}

/** Refines the strength-band read using observed rank/suited hand classes from completed hands. */
export function handClassLikelihood(
    player: LearningProfile | undefined, global: LearningProfile | undefined, observation: Observation,
    base: Record<HandBand, Map<string, number>>,
): Record<HandBand, Map<string, number>> | null {
    if (observation.move === "fold") return null;
    const property = observation.move === "raise" ? "raises" : "calls";
    const sources: [ContextLearning | undefined, number][] = [
        [player?.context, 1], [player?.recent, RECENT_WEIGHT], [global?.context, SHARED_WEIGHT],
    ];
    const key = showdownKey(observation);
    const result: Record<HandBand, Map<string, number>> = { weak: new Map(), medium: new Map(), strong: new Map() };
    let hasEvidence = false;
    for (const band of BANDS) {
        const seen = new Map<string, number>();
        let total = 0;
        for (const [data, weight] of sources) {
            for (const [label, entry] of Object.entries(data?.handClasses?.[key]?.[band] ?? {})) {
                const count = entry[property] * weight;
                total += count;
                seen.set(label, (seen.get(label) ?? 0) + count);
            }
        }
        if (!total) continue;
        hasEvidence = true;
        // Rare classes can otherwise get an extreme multiplier from a single observation.
        const confidence = total / (total + 20);
        for (const [label, share] of base[band]) {
            const posterior = ((seen.get(label) ?? 0) + CLASS_PRIOR * share) / (total + CLASS_PRIOR);
            result[band].set(label, Math.max(1 - 0.9 * confidence, Math.min(1 + 7 * confidence, posterior / share)));
        }
    }
    return hasEvidence ? result : null;
}

/**
 * A timing tell: how much more often this player held each hand band when they acted this quickly, compared with
 * all their timed actions. Only the player's own history is used, shrunk towards "no tell" until there is data.
 */
export function timingLikelihood(player: LearningProfile | undefined, observation: Observation): Record<HandBand, number> | null {
    if (!observation.speed || observation.speed === "normal") return null;
    const timed = blendedShowdown(player, undefined, data => data.timing?.[observation.speed!]);
    const all = BANDS.map(band => (["fast", "normal", "slow"] as const)
        .reduce((sum, speed) => sum + blended(player, undefined, data => data.timing?.[speed]?.[band]).actions, 0));
    const total = BANDS.reduce((sum, band) => sum + timed[band].actions, 0);
    const overall = all.reduce((sum, value) => sum + value, 0);
    if (!total || !overall) return null;
    return Object.fromEntries(BANDS.map((band, index) => {
        const ratio = ((timed[band].actions + 1) / (total + 3)) / ((all[index] + 1) / (overall + 3));
        return [band, Math.max(0.25, Math.min(4, (total * ratio + 10) / (total + 10)))];
    })) as Record<HandBand, number>;
}

/**
 * The player's tendencies in this spot. The more evidence there is that they raise light (or only with strong
 * hands) the further the bot shifts its calling, up to 15% equity, so clear leaks are punished harder.
 */
export function contextualTactics(player: LearningProfile, global: LearningProfile, observation: Observation, baseFold: number, baseBluff: number) {
    const facing = blended(player, global, data => data.actions[contextKey(observation.street, true)]);
    const sample = facing.actions;
    const foldRate = (facing.folds + baseFold * 12) / (sample + 12);
    const bluffChance = Math.min(0.25, 0.03 + foldRate * 0.25);
    const reraised = blended(player, global, data => data.actions[reraisedKey(observation.street)]);
    const reraiseFoldRate = (reraised.folds + foldRate * 8) / (reraised.actions + 8);
    const showKey = showdownKey(observation);
    const revealed = blendedShowdown(player, global, data => data.showdowns[showKey]);
    const weakRaises = revealed.weak.raises;
    const revealedRaises = weakRaises + revealed.medium.raises + revealed.strong.raises;
    const weakRaiseRate = (weakRaises + 4) / (revealedRaises + 12);
    const limit = (evidence: number) => 0.08 + 0.07 * evidence / (evidence + 20);
    const adjustment = observation.move === "raise"
        ? Math.max(-limit(revealedRaises), Math.min(limit(revealedRaises), (weakRaiseRate - 1 / 3) * 0.3))
        : 0;
    const weakChecks = revealed.weak.calls;
    const checks = weakChecks + revealed.medium.calls + revealed.strong.calls;
    const weakCheckRate = (weakChecks + 4) / (checks + 12);
    const checkAdjustment = observation.move === "call" && !observation.facing
        ? Math.max(-0.08, Math.min(0.08, (weakCheckRate - 1 / 3) * 0.24))
        : 0;
    return {
        foldRate, bluffChance: Math.max(0, Math.min(0.25, (sample ? bluffChance : baseBluff) + checkAdjustment)),
        revealedRaises, weakRaiseRate, adjustment, revealedChecks: checks, weakCheckRate, checkAdjustment,
        sample, reraiseFoldRate, reraiseSample: reraised.actions,
    };
}
