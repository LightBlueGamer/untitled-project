import { randomInt } from "node:crypto";
import { emptyProfile, planHouseMove, simulateHouseTable } from "./houseLearnsGame.js";
import type { LearningStreet, Observation } from "./houseLearnsLearning.js";
import type { PokerCard } from "./pokerHands.js";

export type PokerBotStyle = "cautious" | "aggressive" | "caller";
export const POKER_BOT_STYLES: PokerBotStyle[] = ["cautious", "aggressive", "caller"];

export interface PokerBotSituation {
    hole: PokerCard[];
    board: PokerCard[];
    opponents: { bet: number; chips: number; observations: Observation[] }[];
    street: LearningStreet;
    position: number;
    pot: number;
    toCall: number;
    currentBet: number;
    bet: number;
    chips: number;
    minRaise: number;
    maxTo: number;
    bigBlind: number;
    totalChips: number;
    canRaise: boolean;
    style: PokerBotStyle;
    temperament: number;
}

export type PokerBotDecision = { action: "fold" | "call"; to: null } | { action: "raise"; to: number };

export function decidePokerBot(
    situation: PokerBotSituation,
    roll: (max: number) => number = randomInt,
): PokerBotDecision {
    const { hole, board, opponents, street, position, pot, toCall, currentBet, bet, chips,
        minRaise, maxTo, bigBlind, totalChips, canRaise, style, temperament } = situation;
    const simulated = simulateHouseTable(hole, board, opponents.map(opponent => opponent.observations), 400, roll);
    const observation = opponents.flatMap(opponent =>
        opponent.observations.filter(action => action.street === street && action.move === "raise" && opponent.bet === currentBet))
        .at(-1) ?? { street, move: "fold", facing: false, large: false };
    const cap = canRaise ? maxTo : currentBet;
    const foldBias = { cautious: 0.9, aggressive: 1.1, caller: 1 }[style] *
        (0.95 + position * 0.1) * (1 + temperament);
    const plan = planHouseMove(simulated.strength, simulated.samples, {
        call: toCall, pot, current: currentBet, botBet: bet,
        opponentBet: Math.max(...opponents.map(opponent => opponent.bet)),
        minRaise, cap, stack: chips, totalChips, blind: bigBlind, street, botRank: simulated.botRank,
        opponents: opponents.map(opponent => ({ bet: opponent.bet, chips: opponent.chips })),
    }, roll(1_000_000) / 1_000_000, emptyProfile(), emptyProfile(), observation, foldBias);
    let chosen = plan.chosen;
    const preference = style === "aggressive" ? "raise" : style === "cautious" && toCall > 0 ? "fold" : "call";
    const candidates = plan.options.filter(option => option.move === preference && !option.restricted)
        .sort((a, b) => b.matchWin - a.matchWin);
    const candidate = candidates[0];
    const spread = plan.best.matchWin - Math.min(...plan.options.map(option => option.matchWin));
    if (candidate && candidate.matchWin >= plan.best.matchWin - Math.max(0.001, spread * 0.08) &&
        roll(100) < 30 + temperament * 100) chosen = candidate;
    return chosen.move === "raise"
        ? { action: "raise", to: chosen.target! }
        : { action: chosen.move, to: null };
}
