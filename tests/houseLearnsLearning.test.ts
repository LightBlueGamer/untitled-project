import { describe, expect, test } from "vitest";
import { contextualTactics, decayRecent, handBand, handClassLikelihood, holeHandClass, RECENT_DECAY, recordAction, recordCompletedHand, timingLikelihood, type Observation } from "../src/game/casino/houseLearnsLearning.js";
import { completeHouseLearning, emptyProfile, houseGameView, newHouseGame, playHouseAction } from "../src/game/casino/houseLearnsGame.js";
import { flatDecision, planFlat } from "./houseLearnsTestUtils.js";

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
        expect(flatDecision(0.30, 50, 100, false, 1, loose, shared, raise)).toBe("call");
        expect(flatDecision(0.30, 50, 100, false, 1, tight, shared, raise)).toBe("fold");
        const different = { ...raise, street: "flop" as const };
        expect(flatDecision(0.30, 50, 100, false, 1, loose, shared, different))
            .toBe(flatDecision(0.30, 50, 100, false, 1, tight, shared, different));
        expect(flatDecision(0.30, 50, 100, false, 1, shared, loose, raise)).toBe("call");
        expect(flatDecision(0.30, 50, 100, false, 1, shared, tight, raise)).toBe("fold");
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
        expect(flatDecision(0.3, 0, 100, true, 0.15, folder, emptyProfile(), checked)).toBe("raise");
        expect(flatDecision(0.3, 0, 100, true, 0.15, caller, emptyProfile(), checked)).toBe("call");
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
        expect(flatDecision(0.3, 0, 100, true, 0.1, weakChecker, emptyProfile(), check)).toBe("raise");
        expect(flatDecision(0.3, 0, 100, true, 0.1, strongChecker, emptyProfile(), check)).toBe("call");
        expect(planFlat(0.3, 0, 100, true, 0.1, emptyProfile(), weakChecker, check).foldRate)
            .toBeGreaterThan(planFlat(0.3, 0, 100, true, 0.1, emptyProfile(), strongChecker, check).foldRate);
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
        const classes = Object.values(player.context!.handClasses!["preflop:facing:large"])
            .flatMap(band => Object.entries(band));
        expect(classes).toHaveLength(1);
        expect(classes[0][0]).toBe(holeHandClass(game.seats[0].hole));
        expect(classes[0][1].raises).toBe(1);
        completeHouseLearning(game, player, global);
        expect(classes[0][1].raises).toBe(1);
    });

    test("learns action-specific hand classes with smoothing, context separation and shared weighting", () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const action: Observation = { street: "preflop", facing: true, large: true, move: "raise" };
        const hand = [{ rank: "A", suit: "♠" }, { rank: "9", suit: "♥" }];
        const base = { weak: new Map([["A9o", 0.02], ["K9o", 0.98]]), medium: new Map<string, number>(), strong: new Map<string, number>() };
        expect(handClassLikelihood(player, global, action, base)).toBeNull();
        recordCompletedHand(player, [action], hand, [], { recent: true });
        const single = handClassLikelihood(player, global, action, base)!;
        expect(single.weak.get("A9o")).toBeGreaterThan(1);
        expect(single.weak.get("A9o")).toBeLessThan(1.2);
        expect(single.weak.get("K9o")).toBeLessThan(1);
        const rareBase = { ...base, weak: new Map([["A9o", 0.000001], ["K9o", 0.999999]]) };
        expect(handClassLikelihood(player, global, action, rareBase)!.weak.get("A9o")).toBeLessThan(2);
        expect(handClassLikelihood(player, global, { ...action, move: "call" }, base)).toBeNull();
        expect(handClassLikelihood(player, global, { ...action, street: "flop" }, base)).toBeNull();
        expect(handClassLikelihood(player, global, { ...action, large: false }, base)).toBeNull();
        expect(handClassLikelihood(player, global, { ...action, facing: false }, base)).toBeNull();
        recordCompletedHand(global, [action], hand, []);
        const sharedOnly = handClassLikelihood(undefined, global, action, base)!;
        expect(sharedOnly.weak.get("A9o")).toBeGreaterThan(1);
        expect(sharedOnly.weak.get("A9o")).toBeLessThan(single.weak.get("A9o")!);
        expect(handClassLikelihood({ ...player, recent: undefined }, undefined, action, base)!.weak.get("A9o"))
            .toBeLessThan(single.weak.get("A9o")!);
        const legacy = { ...player, context: { actions: {}, showdowns: player.context!.showdowns }, recent: undefined };
        expect(handClassLikelihood(legacy, undefined, action, base)).toBeNull();
    });

    test("fades and prunes recent hand classes without altering all-time counts", () => {
        const player = emptyProfile();
        const action: Observation = { street: "preflop", facing: true, large: false, move: "call" };
        recordCompletedHand(player, [action], weak, [], { recent: true });
        expect(player.recent?.handClasses?.["preflop:facing:small"].weak?.["72o"].calls).toBe(1);
        decayRecent(player);
        expect(player.recent?.handClasses?.["preflop:facing:small"].weak?.["72o"].calls).toBeCloseTo(RECENT_DECAY);
        for (let i = 0; i < 60; i++) decayRecent(player);
        expect(player.recent?.handClasses?.["preflop:facing:small"]).toBeUndefined();
        expect(player.context?.handClasses?.["preflop:facing:small"].weak?.["72o"].calls).toBe(1);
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

    test("picks up timing tells from hands the player showed", () => {
        const player = emptyProfile();
        for (let i = 0; i < 30; i++) {
            recordCompletedHand(player, [{ ...raise, speed: "fast" }], weak, board);
            recordCompletedHand(player, [{ ...raise, speed: "slow" }], strong, board);
        }
        const fast = timingLikelihood(player, { ...raise, speed: "fast" })!;
        const slow = timingLikelihood(player, { ...raise, speed: "slow" })!;
        expect(fast.weak).toBeGreaterThan(1.3);
        expect(fast.strong).toBeLessThan(0.8);
        expect(slow.strong).toBeGreaterThan(1.3);
        expect(timingLikelihood(player, { ...raise, speed: "normal" })).toBeNull();
        expect(timingLikelihood(emptyProfile(), { ...raise, speed: "fast" })).toBeNull();
    });

    test("weights the player's recent play extra and fades it every hand", () => {
        const faced: Observation = { street: "flop", facing: true, large: false, move: "call" };
        const changed = emptyProfile();
        const steady = emptyProfile();
        for (let i = 0; i < 40; i++) {
            recordAction(changed, faced);
            recordAction(steady, faced);
        }
        // Lately this player has started folding.
        for (let i = 0; i < 10; i++) recordAction(changed, { ...faced, move: "fold" }, { recent: true });
        for (let i = 0; i < 10; i++) recordAction(steady, { ...faced, move: "fold" });
        const foldRate = (profile: ReturnType<typeof emptyProfile>) => contextualTactics(profile, emptyProfile(), faced, 0.25, 0.09).foldRate;
        expect(foldRate(changed)).toBeGreaterThan(foldRate(steady) + 0.1);
        decayRecent(changed);
        expect(changed.recent?.actions["flop:facing"].folds).toBeCloseTo(10 * RECENT_DECAY);
        expect(changed.context?.actions["flop:facing"].folds).toBe(10);
        for (let i = 0; i < 60; i++) decayRecent(changed);
        expect(changed.recent?.actions["flop:facing"]).toBeUndefined();
        expect(foldRate(changed)).toBeCloseTo(foldRate(steady));
    });

    test("records how fast the player acted, overbets, and answers to re-raises", () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const game = newHouseGame(100, player, global);
        playHouseAction(game, "raise", 200, player, global, { bot: false, ms: 1000 });
        expect(game.observations?.at(-1)).toMatchObject({ street: "preflop", move: "raise", overbet: true, speed: "fast" });
        expect(game.observations?.at(-1)).not.toHaveProperty("reraised");
        // Prestigious re-raises over the player's raise.
        game.seats[1].chips -= 600 - game.seats[1].bet;
        game.seats[1].total += 600 - game.seats[1].bet;
        game.seats[1].bet = 600;
        game.actions!.push({ seat: "house", move: "raise", amount: 600, allIn: false });
        game.turn = 0;
        playHouseAction(game, "fold", undefined, player, global, { bot: false, ms: 20000 });
        expect(player.context?.actions["preflop:reraised"]).toMatchObject({ actions: 1, folds: 1 });
        expect(player.recent?.actions["preflop:reraised"]).toBeDefined();
        expect(global.recent).toBeUndefined();
        expect(player.context?.timing?.slow).toBeDefined();
    });
});
