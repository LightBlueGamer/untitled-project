import { describe, expect, test, vi } from "vitest";
import * as house from "../src/game/casino/houseLearnsGame.js";
import { decidePokerBot, type PokerBotSituation } from "../src/game/casino/pokerBot.js";
import type { Observation } from "../src/game/casino/houseLearnsLearning.js";
import type { PokerCard } from "../src/game/casino/pokerHands.js";

const cards = (text: string): PokerCard[] => text.split(" ").map(card => ({
    rank: card.slice(0, -1), suit: card.slice(-1),
}));
const seeded = (seed: number) => (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 2 ** 32 * max);
};
const situation: PokerBotSituation = {
    hole: cards("2♠ 3♠"), board: cards("4♣ 7♦ 9♥"),
    opponents: [{ bet: 0, chips: 180, observations: [] }], street: "flop", position: 1,
    pot: 100, toCall: 0, currentBet: 0, bet: 0, chips: 180, minRaise: 10, maxTo: 180,
    bigBlind: 10, totalChips: 400, canRaise: true, style: "cautious", temperament: 0,
};

describe("House-style table bots", () => {
    test("samples distinct unknown hands and splits a shared board across multiple opponents", () => {
        const result = house.simulateHouseTable(
            cards("2♥ 3♥"), cards("10♠ J♠ Q♠ K♠ A♠"), [[], []], 4, () => 0,
        );
        expect(result.strength).toBeCloseTo(1 / 3);
        expect(result.samples.every(sample => sample.result === 1 / 3)).toBe(true);
    });

    test("accounts for draws, multiple opponents, and actions in the current hand", () => {
        const dry = cards("2♣ 7♦ 9♥");
        const wet = cards("2♠ 7♠ 9♦");
        const hole = cards("A♠ K♠");
        const headsUp = house.simulateHouseTable(hole, wet, [[]], 400, seeded(42)).strength;
        const multiway = house.simulateHouseTable(hole, wet, [[], [], [], []], 400, seeded(42)).strength;
        const withoutDraw = house.simulateHouseTable(hole, dry, [[]], 400, seeded(42)).strength;
        expect(headsUp).toBeGreaterThan(withoutDraw + 0.1);
        expect(multiway).toBeLessThan(headsUp);
        const bet: Observation = { street: "flop", move: "raise", facing: false, large: true, overbet: true };
        const unobserved = house.simulateHouseTable(cards("A♠ 9♣"), dry, [[]], 1000, seeded(42)).strength;
        const observed = house.simulateHouseTable(cards("A♠ 9♣"), dry, [[bet]], 1000, seeded(42)).strength;
        expect(observed).toBeLessThan(unobserved - 0.04);
        expect(house.simulateHouseTable(cards("A♠ 9♣"), dry, [[]], 1000, seeded(42)).strength).toBe(unobserved);
    });

    test("uses the House action planner with empty learning profiles and public observations", () => {
        const spy = vi.spyOn(house, "planHouseMove");
        const observation: Observation = { street: "flop", move: "raise", facing: false, large: true };
        try {
            decidePokerBot({
                ...situation, toCall: 20, currentBet: 20,
                opponents: [{ bet: 20, chips: 160, observations: [observation] }],
            }, seeded(42));
            const args = spy.mock.calls[0];
            expect(args[2].street).toBe("flop");
            expect(args[2].opponents).toEqual([{ bet: 20, chips: 160 }]);
            expect(args[4]).toEqual(house.emptyProfile());
            expect(args[5]).toEqual(house.emptyProfile());
            expect(args[6]).toEqual(observation);
        } finally {
            spy.mockRestore();
        }
    });

    test("does not count an all-in opponent as able to fold to a multiway raise", () => {
        const samples = Array.from({ length: 10 }, (_, rank) => ({ rank, result: rank < 5 ? 1 : 0 }));
        const observation: Observation = { street: "flop", move: "raise", facing: false, large: false };
        const plan = (allIn: boolean) => house.planHouseMove(0.5, samples, {
            call: 20, pot: 100, current: 20, botBet: 0, opponentBet: 20, minRaise: 10,
            cap: 100, stack: 100, totalChips: 400, blind: 10, street: "flop",
            opponents: [{ bet: 20, chips: allIn ? 0 : 80 }, { bet: 20, chips: 80 }],
        }, 1, house.emptyProfile(), house.emptyProfile(), observation);
        const activeRaises = plan(false).options.filter(option => option.move === "raise");
        const allInRaises = plan(true).options.filter(option => option.move === "raise");
        expect(activeRaises.some(option => option.foldChance > 0)).toBe(true);
        expect(allInRaises.every(option => option.foldChance === 0)).toBe(true);
    });

    test("mixes personality without making aggressive bots always bluff", () => {
        const raises = (style: PokerBotSituation["style"]) => Array.from({ length: 20 }, (_, i) =>
            decidePokerBot({ ...situation, style }, seeded(i + 1)).action).filter(action => action === "raise").length;
        const aggressive = raises("aggressive");
        expect(aggressive).toBeGreaterThan(raises("cautious"));
        expect(aggressive).toBeLessThan(20);
    });

    test("gives bots with the same style slightly different assumptions", () => {
        const spy = vi.spyOn(house, "planHouseMove");
        try {
            decidePokerBot({ ...situation, temperament: -0.06 }, seeded(42));
            decidePokerBot({ ...situation, temperament: 0.06 }, seeded(42));
            expect(spy.mock.calls[0][7]).toBeLessThan(spy.mock.calls[1][7]!);
        } finally {
            spy.mockRestore();
        }
    });

    test("never raises when no opponent can respond", () => {
        const result = decidePokerBot({
            ...situation, hole: cards("9♠ 9♣"), opponents: [{ bet: 20, chips: 0, observations: [] }],
            toCall: 20, currentBet: 20, canRaise: false,
        }, seeded(42));
        expect(result.action).not.toBe("raise");
    });
});
