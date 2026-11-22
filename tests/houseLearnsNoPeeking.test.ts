import { describe, expect, test, vi } from "vitest";

const rng = vi.hoisted(() => ({ seed: 1 }));
vi.mock("node:crypto", async importOriginal => {
    const crypto = await importOriginal<typeof import("node:crypto")>();
    return {
        ...crypto,
        randomInt: (max: number) => {
            rng.seed = (rng.seed * 1664525 + 1013904223) >>> 0;
            return rng.seed % max;
        },
    };
});

import {
    completeHouseLearning, createHousePonder, emptyProfile, houseAnticipations, housePonderRunouts, ponderHouseRound, houseDebugEstimate, newHouseGame, nextHouseHand, playBot, thinkHouseMove,
} from "../src/houseLearnsGame.js";
import { flatDecision } from "./houseLearnsTestUtils.js";
import type { Observation } from "../src/houseLearnsLearning.js";

describe("Prestigious hidden-card isolation", () => {
    test("takes the same active-hand action with the same randomness despite different player cards", () => {
        const first = newHouseGame(100, emptyProfile(), emptyProfile());
        first.stage = "preflop";
        first.turn = 1;
        first.seats[0].acted = false;
        first.seats[0].hole = [{ rank: "2", suit: "♠" }, { rank: "3", suit: "♥" }];
        const second = structuredClone(first);
        second.seats[0].hole = [{ rank: "A", suit: "♠" }, { rank: "A", suit: "♥" }];
        const player = emptyProfile();
        const global = emptyProfile();
        rng.seed = 123;
        playBot(first, player, global);
        rng.seed = 123;
        playBot(second, player, global);
        expect(first.stage).toBe(second.stage);
        expect(first.message).toBe(second.message);
        expect(first.seats[1]).toEqual(second.seats[1]);
        expect(player).toEqual(emptyProfile());
        expect(global).toEqual(emptyProfile());
    });

    test("does not use the order of the undealt deck when choosing an action", () => {
        const first = newHouseGame(100, emptyProfile(), emptyProfile());
        first.stage = "preflop";
        first.turn = 1;
        first.seats[0].acted = false;
        const second = structuredClone(first);
        second.deck.reverse();
        expect(second.deck).not.toEqual(first.deck);
        rng.seed = 123;
        playBot(first, emptyProfile(), emptyProfile());
        rng.seed = 123;
        playBot(second, emptyProfile(), emptyProfile());
        expect(first.message).toBe(second.message);
        expect(first.seats[1]).toEqual(second.seats[1]);
        expect(first.reasoning).toEqual(second.reasoning);
        const trace = first.reasoning?.at(-1);
        expect(trace).toBeDefined();
        expect(trace!.estimate.nextCards.reduce((sum, item) => sum + item.probability, 0)).toBeCloseTo(1);
        expect(trace!.estimate.nextCards.some(item => trace!.hole.some(card => card.rank === item.card.rank && card.suit === item.card.suit))).toBe(false);
        expect(trace!.plan!.options).toContainEqual(trace!.plan!.best);
        expect(trace!.decision).toBe(trace!.plan!.chosen.move);
    });

    test("deliberates to the same move regardless of hidden player cards or deck order", async () => {
        const first = newHouseGame(100, emptyProfile(), emptyProfile(), { bot: false });
        first.stage = "preflop";
        first.turn = 1;
        first.seats[0].acted = false;
        const second = structuredClone(first);
        second.seats[0].hole = [{ rank: "A", suit: "♠" }, { rank: "A", suit: "♥" }];
        second.deck.reverse();
        const think = async (game: typeof first) => {
            rng.seed = 321;
            const { thinking, ...thought } = await thinkHouseMove(game, emptyProfile(), emptyProfile(), { minMs: 0, maxMs: 0 });
            return { thought, votes: thinking.votes, rounds: thinking.rounds };
        };
        expect(await think(first)).toEqual(await think(second));
    });

    test("ponders during the player's turn without using the player's cards or deck order", async () => {
        const first = newHouseGame(100, emptyProfile(), emptyProfile(), { bot: false });
        first.stage = "preflop";
        first.turn = 0;
        first.seats[0].acted = false;
        const second = structuredClone(first);
        second.seats[0].hole = [{ rank: "A", suit: "♠" }, { rank: "A", suit: "♥" }];
        second.deck.reverse();
        const ponderThenThink = async (game: typeof first) => {
            rng.seed = 555;
            const ponder = createHousePonder(game, emptyProfile(), emptyProfile());
            for (let round = 0; round < 3; round++) ponderHouseRound(ponder);
            const samples = structuredClone(ponder.samples);
            const anticipations = houseAnticipations(ponder);
            const ponderRunouts = housePonderRunouts(ponder);
            const turn = structuredClone(game);
            turn.turn = 1;
            const { thinking, ...thought } = await thinkHouseMove(turn, emptyProfile(), emptyProfile(), { minMs: 0, maxMs: 0, ponder });
            return { samples, anticipations, ponderRunouts, thought, votes: thinking.votes, pondered: thinking.pondered, runouts: thinking.runouts };
        };
        const a = await ponderThenThink(first);
        expect(a.pondered).toBeGreaterThan(0);
        expect(a.anticipations.some(item => item.rounds > 0)).toBe(true);
        expect(a.runouts!.examples.length).toBeGreaterThan(0);
        expect(a).toEqual(await ponderThenThink(second));
    });

    test("does not use unseen discarded cards from a previous hand", () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const first = newHouseGame(1000, player, global);
        first.stage = "between";
        first.revealBot = false;
        first.seats[0].chips = first.seats[1].chips = 1000;
        nextHouseHand(first, player, global);
        first.stage = "preflop";
        first.turn = 1;
        first.seats[0].acted = false;
        const second = structuredClone(first);
        const discard = second.shoe!.discard;
        [discard[0], second.deck[0]] = [second.deck[0], discard[0]];
        [second.seats[0].hole[0], second.deck[1]] = [second.deck[1], second.seats[0].hole[0]];
        rng.seed = 123;
        const preview = houseDebugEstimate(first);
        rng.seed = 123;
        expect(houseDebugEstimate(second)).toEqual(preview);
        rng.seed = 123;
        playBot(first, player, global);
        rng.seed = 123;
        playBot(second, player, global);
        expect(first.message).toBe(second.message);
        expect(first.seats[1]).toEqual(second.seats[1]);
        expect(first.reasoning).toEqual(second.reasoning);
    });

    test("uses only the contestable pot when facing an oversized all-in", () => {
        const game = newHouseGame(100, emptyProfile(), emptyProfile());
        game.stage = "river";
        game.turn = 1;
        game.board = [{ rank: "2", suit: "♠" }, { rank: "3", suit: "♠" }, { rank: "4", suit: "♦" }, { rank: "5", suit: "♥" }, { rank: "9", suit: "♣" }];
        game.seats[0] = { chips: 0, bet: 1000, total: 1000, acted: true, hole: [{ rank: "A", suit: "♠" }, { rank: "A", suit: "♥" }] };
        game.seats[1] = { chips: 20, bet: 0, total: 0, acted: false, hole: [{ rank: "7", suit: "♣" }, { rank: "8", suit: "♥" }] };
        game.observations = [];
        rng.seed = 123;
        playBot(game, emptyProfile(), emptyProfile());
        expect(game.message).toBe("You win the hand.");
    });

    test("learns from revealed past hands without using the undealt deck or current hidden cards", () => {
        const observation: Observation = { street: "river", move: "raise", facing: false, large: true };
        const game = newHouseGame(100, emptyProfile(), emptyProfile());
        game.stage = "between";
        game.revealBot = true;
        game.board = [{ rank: "A", suit: "♣" }, { rank: "K", suit: "♣" }, { rank: "Q", suit: "♦" }, { rank: "8", suit: "♦" }, { rank: "3", suit: "♠" }];
        const weak = structuredClone(game);
        weak.seats[0].hole = [{ rank: "2", suit: "♠" }, { rank: "7", suit: "♥" }];
        const sameWeak = structuredClone(weak);
        sameWeak.deck.reverse();
        const strong = structuredClone(game);
        strong.seats[0].hole = [{ rank: "A", suit: "♠" }, { rank: "A", suit: "♥" }];
        const weakProfile = emptyProfile();
        const sameWeakProfile = emptyProfile();
        const strongProfile = emptyProfile();
        for (let i = 0; i < 50; i++) {
            weak.observations = [observation];
            sameWeak.observations = [observation];
            strong.observations = [observation];
            completeHouseLearning(weak, weakProfile, emptyProfile());
            completeHouseLearning(sameWeak, sameWeakProfile, emptyProfile());
            completeHouseLearning(strong, strongProfile, emptyProfile());
        }
        expect(sameWeakProfile).toEqual(weakProfile);
        expect(flatDecision(0.30, 50, 100, false, 1, weakProfile, emptyProfile(), observation)).toBe("call");
        expect(flatDecision(0.30, 50, 100, false, 1, strongProfile, emptyProfile(), observation)).toBe("fold");

        const first = newHouseGame(100, weakProfile, emptyProfile());
        first.stage = "preflop";
        first.turn = 1;
        first.seats[0].acted = false;
        const second = structuredClone(first);
        [second.seats[0].hole[0], second.deck[0]] = [second.deck[0], second.seats[0].hole[0]];
        second.deck.reverse();
        rng.seed = 123;
        playBot(first, weakProfile, emptyProfile());
        rng.seed = 123;
        playBot(second, weakProfile, emptyProfile());
        expect(first.message).toBe(second.message);
        expect(first.seats[1]).toEqual(second.seats[1]);
    });
});
