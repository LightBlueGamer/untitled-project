import { type HouseSituation, planHouseMove, type PlayerProfile } from "../src/game/casino/houseLearnsGame.js";
import type { Observation } from "../src/game/casino/houseLearnsLearning.js";

// Plans a move where the bot wins `strength` of showdowns regardless of how strong the opponent looks.
export function planFlat(
    strength: number, call: number, pot: number, canRaise: boolean, roll: number,
    player: PlayerProfile, global: PlayerProfile, observation: Observation,
) {
    const samples = Array.from({ length: 100 }, (_, rank) => ({ rank, result: rank % 10 < strength * 10 ? 1 : 0 }));
    return planHouseMove(strength, samples, {
        call, pot, current: call, botBet: 0, opponentBet: call, minRaise: 20,
        cap: canRaise ? 500 : call, stack: 500, totalChips: 1000,
    }, roll, player, global, observation);
}

export const flatDecision = (...args: Parameters<typeof planFlat>) => planFlat(...args).chosen.move;

// Plans a move on a 2,000-chip-deep flop (100 big blinds) unless overridden; `strength` of the runouts are won.
export function planSpot(
    strength: number, overrides: Partial<HouseSituation>, roll: number,
    player: PlayerProfile, global: PlayerProfile, observation: Observation, samples = flatSamples(strength),
) {
    return planHouseMove(strength, samples, {
        call: 0, pot: 100, current: 0, botBet: 0, opponentBet: 0, minRaise: 20, cap: 2000, stack: 2000,
        totalChips: 4000, blind: 20, street: "flop", botRank: 50, ...overrides,
    }, roll, player, global, observation);
}

export const flatSamples = (strength: number) =>
    Array.from({ length: 100 }, (_, rank) => ({ rank, result: rank % 10 < strength * 10 ? 1 : 0 }));
