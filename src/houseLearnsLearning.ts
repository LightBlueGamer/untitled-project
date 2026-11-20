import { bestHand, compareScores, rankValue, type PokerCard } from "./pokerHands.js";

export type LearningStreet = "preflop" | "flop" | "turn" | "river";
export type LearningMove = "fold" | "call" | "raise";
export type HandBand = "weak" | "medium" | "strong";
export interface Observation {
    street: LearningStreet;
    move: LearningMove;
    facing: boolean;
    large: boolean;
}
export interface Counts { actions: number; folds: number; calls: number; raises: number }
export interface ShowdownCounts { weak: Counts; medium: Counts; strong: Counts }
export interface ContextLearning {
    actions: Record<string, Counts>;
    showdowns: Record<string, ShowdownCounts>;
}
export interface LearningProfile {
    actions: number;
    raises: number;
    calls: number;
    folds: number;
    context?: ContextLearning;
}

const counts = (): Counts => ({ actions: 0, folds: 0, calls: 0, raises: 0 });
const streetLengths: Record<LearningStreet, number> = { preflop: 0, flop: 3, turn: 4, river: 5 };
export const contextKey = (street: LearningStreet, facing: boolean) => `${street}:${facing ? "facing" : "unopened"}`;
export const showdownKey = (observation: Observation) =>
    `${contextKey(observation.street, observation.facing)}:${observation.large ? "large" : "small"}`;

function increment(target: Counts, move: LearningMove) {
    target.actions++;
    target[move === "raise" ? "raises" : move === "fold" ? "folds" : "calls"]++;
}

function context(profile: LearningProfile): ContextLearning {
    return profile.context ??= { actions: {}, showdowns: {} };
}

export function recordAction(profile: LearningProfile, observation: Observation) {
    const data = context(profile);
    const key = contextKey(observation.street, observation.facing);
    increment(data.actions[key] ??= counts(), observation.move);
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

export function recordCompletedHand(profile: LearningProfile, observations: Observation[], hole: PokerCard[], board: PokerCard[]) {
    const data = context(profile);
    for (const observation of observations) {
        const band = handBand(hole, board.slice(0, streetLengths[observation.street]));
        const entry = data.showdowns[showdownKey(observation)] ??= { weak: counts(), medium: counts(), strong: counts() };
        increment(entry[band], observation.move);
    }
}

export function contextualTactics(player: LearningProfile, global: LearningProfile, observation: Observation, baseFold: number, baseBluff: number) {
    const key = contextKey(observation.street, true);
    const p = player.context?.actions[key];
    const g = global.context?.actions[key];
    const sample = (p?.actions ?? 0) + (g?.actions ?? 0) * 0.1;
    const folds = (p?.folds ?? 0) + (g?.folds ?? 0) * 0.1;
    const foldRate = (folds + baseFold * 12) / (sample + 12);
    const bluffChance = Math.min(0.25, 0.03 + foldRate * 0.25);
    const showKey = showdownKey(observation);
    const personal = player.context?.showdowns[showKey];
    const shared = global.context?.showdowns[showKey];
    const weakRaises = (personal?.weak.raises ?? 0) + (shared?.weak.raises ?? 0) * 0.1;
    const strongRaises = (personal?.strong.raises ?? 0) + (shared?.strong.raises ?? 0) * 0.1;
    const mediumRaises = (personal?.medium.raises ?? 0) + (shared?.medium.raises ?? 0) * 0.1;
    const revealedRaises = weakRaises + strongRaises + mediumRaises;
    const weakRaiseRate = (weakRaises + 4) / (revealedRaises + 12);
    const adjustment = observation.move === "raise"
        ? Math.max(-0.08, Math.min(0.08, (weakRaiseRate - 1 / 3) * 0.24))
        : 0;
    const weakChecks = (personal?.weak.calls ?? 0) + (shared?.weak.calls ?? 0) * 0.1;
    const checks = weakChecks + (personal?.medium.calls ?? 0) + (shared?.medium.calls ?? 0) * 0.1 +
        (personal?.strong.calls ?? 0) + (shared?.strong.calls ?? 0) * 0.1;
    const weakCheckRate = (weakChecks + 4) / (checks + 12);
    const checkAdjustment = observation.move === "call" && !observation.facing
        ? Math.max(-0.08, Math.min(0.08, (weakCheckRate - 1 / 3) * 0.24))
        : 0;
    return {
        foldRate, bluffChance: Math.max(0, Math.min(0.25, (sample ? bluffChance : baseBluff) + checkAdjustment)),
        revealedRaises, weakRaiseRate, adjustment, revealedChecks: checks, weakCheckRate, checkAdjustment,
    };
}
