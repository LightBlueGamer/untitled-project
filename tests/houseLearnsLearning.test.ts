import { describe, expect, test } from "vitest";
import { contextualTactics, handBand, recordAction, recordCompletedHand, type Observation } from "../src/houseLearnsLearning.js";
import { completeHouseLearning, emptyProfile, houseBotDecision, houseGameView, newHouseGame, playHouseAction } from "../src/houseLearnsGame.js";

const raise: Observation = { street: "river", facing: false, large: true, move: "raise" };
const weak = [{ rank: "2", suit: "♠" }, { rank: "7", suit: "♥" }];
const strong = [{ rank: "A", suit: "♠" }, { rank: "A", suit: "♥" }];
const board = [{ rank: "A", suit: "♣" }, { rank: "K", suit: "♣" }, { rank: "Q", suit: "♦" }, { rank: "8", suit: "♦" }, { rank: "3", suit: "♠" }];

describe("House Learns contextual learning", () => {
    test("classifies revealed cards at each action's street, not the final board", () => {
        expect(handBand(weak, [])).toBe("weak");
        expect(handBand(strong, [])).toBe("strong");
        expect(handBand(weak, board)).toBe("weak");
        expect(handBand(strong, board)).toBe("strong");
        const profile = emptyProfile();
        const actions: Observation[] = [{ ...raise, street: "preflop", large: false }, raise];
        recordCompletedHand(profile, actions, strong, board);
        expect(profile.context?.showdowns["preflop:unopened:small"].strong.raises).toBe(1);
        expect(profile.context?.showdowns["river:unopened:large"].strong.raises).toBe(1);
    });

    test("changes actual decisions for observed weak and strong raises, separately per context", () => {
        const loose = emptyProfile();
        const tight = emptyProfile();
        const shared = emptyProfile();
        for (let i = 0; i < 50; i++) {
            recordCompletedHand(loose, [raise], weak, board);
            recordCompletedHand(tight, [raise], strong, board);
        }
        expect(houseBotDecision(0.30, 50, 100, false, 1, loose, shared, raise)).toBe("call");
        expect(houseBotDecision(0.30, 50, 100, false, 1, tight, shared, raise)).toBe("fold");
        const different = { ...raise, street: "flop" as const };
        expect(houseBotDecision(0.30, 50, 100, false, 1, loose, shared, different))
            .toBe(houseBotDecision(0.30, 50, 100, false, 1, tight, shared, different));
        expect(houseBotDecision(0.30, 50, 100, false, 1, shared, loose, raise)).toBe("call");
        expect(houseBotDecision(0.30, 50, 100, false, 1, shared, tight, raise)).toBe("fold");
    });

    test("uses street-specific folds to choose when to bluff", () => {
        const folder = emptyProfile();
        const caller = emptyProfile();
        const faced: Observation = { street: "flop", facing: true, large: false, move: "fold" };
        for (let i = 0; i < 100; i++) {
            recordAction(folder, faced);
            recordAction(caller, { ...faced, move: "call" });
        }
        const checked: Observation = { ...faced, facing: false, move: "call" };
        expect(houseBotDecision(0.3, 0, 100, true, 0.15, folder, emptyProfile(), checked)).toBe("raise");
        expect(houseBotDecision(0.3, 0, 100, true, 0.15, caller, emptyProfile(), checked)).toBe("call");
        expect(contextualTactics(folder, emptyProfile(), checked, 0.25, 0.0925).foldRate).toBeGreaterThan(0.8);
    });

    test("adapts bluffing after checks based on revealed weak and strong hands", () => {
        const weakChecker = emptyProfile();
        const strongChecker = emptyProfile();
        const check: Observation = { street: "river", facing: false, large: false, move: "call" };
        for (let i = 0; i < 50; i++) {
            recordCompletedHand(weakChecker, [check], weak, board);
            recordCompletedHand(strongChecker, [check], strong, board);
        }
        expect(houseBotDecision(0.3, 0, 100, true, 0.1, weakChecker, emptyProfile(), check)).toBe("raise");
        expect(houseBotDecision(0.3, 0, 100, true, 0.1, strongChecker, emptyProfile(), check)).toBe("call");
        expect(houseBotDecision(0.3, 0, 100, true, 0.1, emptyProfile(), weakChecker, check)).toBe("raise");
        expect(houseBotDecision(0.3, 0, 100, true, 0.1, emptyProfile(), strongChecker, check)).toBe("call");
    });
    test("classifies player folds after the hand ends without revealing the bot or journal", () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const game = newHouseGame(100, player, global);
        playHouseAction(game, "fold", undefined, player, global);
        const folded = player.context?.showdowns["preflop:facing:small"];
        expect(folded && Object.values(folded).reduce((sum, band) => sum + band.folds, 0)).toBe(1);
        expect(global.context).toEqual(player.context);
        expect(game.observations).toEqual([]);
        expect(houseGameView(game)).not.toHaveProperty("observations");
        expect(houseGameView(game).bot.hole).toEqual([]);
        completeHouseLearning(game, player, global);
        expect(folded && Object.values(folded).reduce((sum, band) => sum + band.folds, 0)).toBe(1);
    });

    test("forbids classifying an active hand, but learns after Prestigious folds", () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const game = newHouseGame(100, player, global);
        game.observations = [{ street: "preflop", move: "raise", facing: true, large: true }];
        expect(() => completeHouseLearning(game, player, global)).toThrow("active hand");
        expect(player.context).toBeUndefined();
        game.stage = "between";
        game.revealBot = false;
        completeHouseLearning(game, player, global);
        const bands = player.context?.showdowns["preflop:facing:large"];
        expect(bands && Object.values(bands).reduce((sum, band) => sum + band.raises, 0)).toBe(1);
        expect(global.context).toEqual(player.context);
        expect(game.observations).toEqual([]);
    });

    test("records the current action and earlier streets exactly once at showdown", () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const game = newHouseGame(100, player, global);
        game.stage = "river";
        game.turn = 0;
        game.board = board;
        game.seats[0] = { chips: 10, bet: 90, total: 90, acted: false, hole: strong };
        game.seats[1] = { chips: 0, bet: 100, total: 100, acted: true, hole: [{ rank: "K", suit: "♠" }, { rank: "K", suit: "♥" }] };
        game.observations = [{ ...raise, street: "flop" }];
        playHouseAction(game, "call", undefined, player, global);
        expect(player.context?.showdowns["flop:unopened:large"].strong.raises).toBe(1);
        expect(player.context?.showdowns["river:facing:small"].strong.calls).toBe(1);
        expect(global.context).toEqual(player.context);
        expect(game.observations).toEqual([]);
    });
});
