import { describe, expect, test } from "vitest";
import { allInEquityNeeded, applyHouseBotMove, createHousePonder, houseAnticipations, housePonderRunouts, ponderHouseRound, emptyProfile, estimateHouseStrength, thinkHouseMove, houseDebugEstimate, houseGameView, houseOpponentRange, houseLearningRates, houseLearningTactics, isRecoverableHouseGame, requiredCertainty, newHouseGame, nextHouseHand, playHouseAction } from "../src/game/casino/houseLearnsGame.js";
import { bestHand, HAND_NAMES, POKER_RANKS, POKER_SUITS } from "../src/game/casino/pokerHands.js";
import { decayRecent, recordAction, recordCompletedHand } from "../src/game/casino/houseLearnsLearning.js";
import { flatDecision, planFlat, planSpot } from "./houseLearnsTestUtils.js";

describe("The House Learns tournament", () => {
    test("predicts different holdings for players with different tendencies within the same strength band", () => {
        const action = { street: "preflop", move: "raise", facing: true, large: true } as const;
        const first = emptyProfile();
        const second = emptyProfile();
        for (let i = 0; i < 60; i++) {
            decayRecent(first);
            decayRecent(second);
            recordCompletedHand(first, [action], [{ rank: "A", suit: "♠" }, { rank: "9", suit: "♥" }], [], { recent: true });
            recordCompletedHand(second, [action], [{ rank: "K", suit: "♠" }, { rank: "9", suit: "♥" }], [], { recent: true });
        }
        const game = newHouseGame(100, emptyProfile(), emptyProfile(), { bot: false });
        game.stage = "preflop";
        game.board = [];
        game.shoe!.seen = [];
        game.seats[1].hole = [{ rank: "2", suit: "♠" }, { rank: "3", suit: "♥" }];
        game.observations = [action];
        const predict = (profile: typeof first) => houseDebugEstimate(game, profile, emptyProfile())!.estimate.scenario!;
        expect(predict(first).label).toBe("A9o");
        expect(predict(second).label).toBe("K9o");
        expect(predict(first).probability).toBeGreaterThan(1 / 1225);
    });

    test("plays to a winner while conserving virtual chips and learning player actions", () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const game = newHouseGame(100, player, global);
        expect(game.seats[0].chips + game.seats[0].total).toBe(5000);
        for (let i = 0; i < 3000 && !game.winner; i++) {
            if (game.stage === "between") nextHouseHand(game, player, global);
            else playHouseAction(game, "call", undefined, player, global);
            expect(game.seats[0].chips + game.seats[1].chips +
                (game.stage === "between" || game.stage === "finished" ? 0 : game.seats[0].total + game.seats[1].total)).toBe(10000);
        }
        expect(game.winner).toMatch(/player|house/);
        expect(player.actions).toBeGreaterThan(0);
        // Only the player's own profile keeps the fading memory of their recent play.
        const { recent, ...allTime } = player;
        expect(recent).toBeDefined();
        expect(global).toEqual(allTime);
    }, 30_000);

    test("deliberates for at least the minimum time before applying a voted move", async () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const game = newHouseGame(100, player, global, { bot: false });
        if (game.turn === 0) playHouseAction(game, "call", undefined, player, global, { bot: false });
        expect(houseGameView(game).botThinking).toBe(true);
        const progress: number[] = [];
        const started = Date.now();
        const thought = await thinkHouseMove(game, player, global, {
            minMs: 120, maxMs: 300, roundMs: 20, onProgress: thinking => progress.push(thinking.rounds),
        });
        expect(Date.now() - started).toBeGreaterThanOrEqual(115);
        expect(thought.thinking.rounds).toBeGreaterThan(1);
        expect(progress).toEqual(Array.from({ length: thought.thinking.rounds }, (_, i) => i + 1));
        expect(thought.thinking.simulations).toBe(thought.thinking.rounds * 400);
        expect(thought.thinking.votes.map(vote => vote.move).sort()).toEqual(["All-in", "Call", "Check", "Fold", "Raise"]);
        expect(thought.thinking.votes.filter(vote => !vote.available).every(vote => vote.share === 0)).toBe(true);
        const shares = thought.thinking.votes.map(vote => vote.share);
        expect(shares).toEqual([...shares].sort((a, b) => b - a));
        expect(shares.reduce((sum, share) => sum + share, 0)).toBeCloseTo(1);
        expect(thought.estimate.samples).toBe(thought.thinking.simulations);

        const stale = structuredClone(game);
        stale.actions!.push({ seat: "player", move: "check", amount: 0, allIn: false });
        expect(applyHouseBotMove(stale, player, global, thought)).toBe(false);
        expect(applyHouseBotMove(game, player, global, thought)).toBe(true);
        expect(game.reasoning!.at(-1)!.thinking).toEqual(thought.thinking);
        expect(game.actions!.at(-1)!.seat).toBe("house");
        expect(houseGameView(game).actions).toEqual(game.actions);
        expect(applyHouseBotMove(game, player, global, thought)).toBe(false);
    });

    test("reuses runouts pondered during the player's turn, dropping ones the new board contradicts", async () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const game = newHouseGame(100, player, global, { bot: false });
        if (game.turn === 1) playHouseAction(game, "fold", undefined, player, global, { bot: false });
        if (game.stage === "between") nextHouseHand(game, player, global, { bot: false });
        if (game.turn === 1) throw new Error("expected the player to act first");
        const ponder = createHousePonder(game, player, global);
        for (let round = 0; round < 10; round++) ponderHouseRound(ponder);
        expect(ponder.samples).toHaveLength(4000);
        const raised = structuredClone(game);
        playHouseAction(raised, "raise", Math.max(...raised.seats.map(seat => seat.bet)) + raised.minRaise * 3, player, global, { bot: false });
        const sameStreet = await thinkHouseMove(raised, player, global, { minMs: 0, maxMs: 0, ponder });
        expect(sameStreet.thinking.pondered).toBeGreaterThan(500);
        expect(sameStreet.thinking.pondered).toBeLessThanOrEqual(4000);
        expect(sameStreet.thinking.simulations).toBe(sameStreet.thinking.pondered! + sameStreet.thinking.rounds * 400);

        const flopped = structuredClone(game);
        playHouseAction(flopped, "call", undefined, player, global, { bot: false });
        if (houseBotToActForTest(flopped)) playHouseAction(flopped, "call", undefined, player, global, { bot: false });
        const flop = new Set(flopped.board.map(card => `${card.rank}${card.suit}`));
        const consistent = ponder.samples.filter(sample => sample.runout.slice(0, 3).every(card => flop.has(`${card.rank}${card.suit}`))).length;
        if (flopped.turn === 1 && flopped.stage === "flop") {
            const later = await thinkHouseMove(flopped, player, global, { minMs: 0, maxMs: 0, ponder });
            expect(later.thinking.pondered).toBeLessThanOrEqual(consistent);
        }
        const nextHand = structuredClone(raised);
        nextHand.hand++;
        expect((await thinkHouseMove(nextHand, player, global, { minMs: 0, maxMs: 0, ponder })).thinking.pondered).toBe(0);
    });

    test("keeps pondering with bounded memory and anticipates its reply to likely player actions", async () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const game = newHouseGame(100, player, global, { bot: false });
        if (game.turn === 1) playHouseAction(game, "fold", undefined, player, global, { bot: false });
        if (game.stage === "between") nextHouseHand(game, player, global, { bot: false });
        expect(game.stage).toBe("preflop");
        const ponder = createHousePonder(game, player, global, 1000);
        for (let round = 0; round < 12; round++) ponderHouseRound(ponder);
        expect(ponder.generated).toBe(4800);
        expect(ponder.samples).toHaveLength(1000);
        const anticipations = houseAnticipations(ponder);
        expect(anticipations.map(item => item.label)).toEqual([expect.stringMatching(/^If the player calls/), expect.stringMatching(/^If the player (raises to|goes all-in)/)]);
        for (const item of anticipations) {
            expect(item.closes).toBe(false);
            expect(item.rounds).toBeGreaterThan(0);
            expect(item.votes.reduce((sum, vote) => sum + vote.share, 0)).toBeCloseTo(1);
            expect(item.leaning).toBe(item.votes[0].move);
        }
        const runouts = housePonderRunouts(ponder);
        expect(runouts.total).toBe(4800);
        expect(runouts.examples).toHaveLength(6);
        const key = (card: { rank: string; suit: string }) => `${card.rank}${card.suit}`;
        const botCards = new Set(game.seats[1].hole.map(key));
        for (const example of runouts.examples) {
            const used = [...example.player, ...example.board].map(key);
            expect(example.board).toHaveLength(5);
            expect(new Set(used).size).toBe(7);
            expect(used.some(card => botCards.has(card))).toBe(false);
        }
        expect(runouts.bestNext).toHaveLength(6);
        expect(runouts.bestNext.at(-1)!.equity).toBeGreaterThanOrEqual(runouts.worstNext[0].equity);
        expect(runouts.playerHands.length).toBeGreaterThan(0);
        expect(runouts.playerHands.every((hand, index, list) => !index || list[index - 1].share >= hand.share)).toBe(true);
        const called = structuredClone(game);
        playHouseAction(called, "call", undefined, player, global, { bot: false });
        const continued = await thinkHouseMove(called, player, global, { minMs: 0, maxMs: 0, ponder });
        expect(continued.thinking.anticipated).toBe(anticipations[0].rounds);
        // The leaning comes from the last round's randomized fold read, so it can differ from the final plan.
        expect(continued.plan.options.map(option => option.label)).toContain(continued.thinking.leaning);
        expect(continued.thinking.runouts!.total).toBeGreaterThan(continued.thinking.pondered!);
        const raised = structuredClone(game);
        playHouseAction(raised, "raise", Math.max(...raised.seats.map(seat => seat.bet)) + raised.minRaise, player, global, { bot: false });
        expect((await thinkHouseMove(raised, player, global, { minMs: 0, maxMs: 0, ponder })).thinking.anticipated).toBeUndefined();
    });

    test("live prediction weights board patterns conditional on the guessed player cards", () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const game = newHouseGame(100, player, global, { bot: false });
        if (game.turn === 1) playHouseAction(game, "fold", undefined, player, global, { bot: false });
        if (game.stage === "between") nextHouseHand(game, player, global, { bot: false });
        game.observations = [{ street: "preflop", move: "raise", facing: true, large: true }];
        const ponder = createHousePonder(game, player, global, 800);
        ponderHouseRound(ponder);
        ponderHouseRound(ponder);
        const prediction = housePonderRunouts(ponder).prediction!;
        const key = (card: { rank: string; suit: string }) => `${card.rank}:${card.suit}`;
        const playerCards = new Set(prediction.player.map(key));
        const counts = new Map<number, number>();
        let total = 0;
        for (const sample of ponder.samples) {
            const future = new Set(sample.runout.slice(game.board.length).map(key));
            if ([...playerCards].some(card => future.has(card))) continue;
            const mass = ponder.range.hands.reduce((sum, hand) =>
                sum + (hand.cards.every(card => !future.has(key(card))) ? hand.weight : 0), 0);
            const weight = ponder.range.total / mass;
            const category = bestHand(sample.runout)[0];
            counts.set(category, (counts.get(category) ?? 0) + weight);
            total += weight;
        }
        const [category, count] = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
        expect(prediction.boardPattern).toBe(HAND_NAMES[category]);
        expect(prediction.boardProbability).toBeCloseTo(count / total);
        expect(HAND_NAMES[bestHand(prediction.board)[0]]).toBe(prediction.boardPattern);
        const used = [...game.seats[1].hole, ...prediction.player, ...prediction.board];
        expect(new Set(used.map(card => `${card.rank}:${card.suit}`)).size).toBe(used.length);
    });

    test("hides bot cards while playing and rejects invalid raises", () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const game = newHouseGame(100, player, global);
        expect(houseGameView(game).bot.hole).toEqual([]);
        expect(() => playHouseAction(game, "raise", 100000, player, global)).toThrow("Invalid raise");
        expect(player.actions).toBe(0);
    });

    test("raises the small blind by 10% every hand, rounding up, with the big blind always double it", () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const game = newHouseGame(1000, player, global);
        const blinds = [game.blind];
        for (let hand = 0; hand < 5; hand++) {
            game.stage = "between";
            game.seats[0].chips = 5000;
            game.seats[1].chips = 5000;
            nextHouseHand(game, player, global, { bot: false });
            blinds.push(game.blind);
        }
        expect(blinds).toEqual([20, 22, 26, 30, 34, 38]);
        expect(blinds.every(blind => blind % 2 === 0)).toBe(true);
        game.blind = 9999;
        game.stage = "between";
        nextHouseHand(game, player, global, { bot: false });
        expect(game.blind).toBe(10_000);
    });

    test("uses one deck across hands and resets the count when it reshuffles", () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const game = newHouseGame(1000, player, global);
        const firstPlayer = game.seats[0].hole.slice();
        const firstBot = game.seats[1].hole.slice();
        game.stage = "between";
        game.revealBot = false;
        game.seats[0].chips = game.seats[1].chips = 5000;
        nextHouseHand(game, player, global);
        expect(game.shoe?.shuffle).toBe(1);
        expect(game.shoe?.discard).toEqual(expect.arrayContaining([...firstPlayer, ...firstBot]));
        expect(game.shoe?.seen).toEqual(expect.arrayContaining(firstBot));
        expect(game.shoe?.seen).not.toEqual(expect.arrayContaining(firstPlayer));
        expect(isRecoverableHouseGame(game, 1000)).toBe(true);

        while (game.shoe?.shuffle === 1) {
            game.stage = "between";
            game.revealBot = false;
            game.seats[0].chips = game.seats[1].chips = 5000;
            nextHouseHand(game, player, global);
            expect(isRecoverableHouseGame(game, 1000)).toBe(true);
        }
        expect(game.shoe?.shuffle).toBe(2);
        expect(game.shoe?.discard).toEqual([]);
        expect(game.shoe?.seen).toEqual([]);
        expect(game.deck).toHaveLength(48);
    });

    test("counts revealed opponent cards but not unrevealed cards after a fold", () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const game = newHouseGame(1000, player, global);
        const playerCards = game.seats[0].hole.slice();
        game.board.push(...game.deck.splice(-3));
        const shownBoard = game.board.slice();
        game.stage = "between";
        game.revealBot = true;
        game.seats[0].chips = game.seats[1].chips = 5000;
        nextHouseHand(game, player, global);
        expect(game.shoe?.seen).toEqual(expect.arrayContaining([...playerCards, ...shownBoard]));
        expect(isRecoverableHouseGame(game, 1000)).toBe(true);
    });

    test("deals a hand with exactly nine cards left and reshuffles before the next", () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const game = newHouseGame(1000, player, global);
        while (game.deck.length > 12) {
            game.stage = "between";
            game.revealBot = false;
            game.seats[0].chips = game.seats[1].chips = 5000;
            nextHouseHand(game, player, global);
        }
        game.board.push(...game.deck.splice(-3));
        expect(game.deck).toHaveLength(9);
        game.stage = "between";
        game.seats[0].chips = game.seats[1].chips = 5000;
        nextHouseHand(game, player, global);
        expect(game.shoe?.shuffle).toBe(1);
        expect(game.deck).toHaveLength(5);
        expect(isRecoverableHouseGame(game, 1000)).toBe(true);
        game.stage = "between";
        game.seats[0].chips = game.seats[1].chips = 5000;
        nextHouseHand(game, player, global);
        expect(game.shoe?.shuffle).toBe(2);
        expect(game.deck).toHaveLength(48);
    });

    test("recovers a legacy match and starts counting from its current hand", () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const saved = newHouseGame(1000, player, global);
        delete saved.shoe;
        delete saved.reasoning;
        delete saved.startingChips;
        for (const seat of saved.seats) seat.chips -= 4000;
        const game = JSON.parse(JSON.stringify(saved));
        expect(isRecoverableHouseGame(game, 1000)).toBe(true);
        const known = game.seats[1].hole.slice();
        game.stage = "between";
        game.revealBot = false;
        game.seats[0].chips = game.seats[1].chips = 1000;
        nextHouseHand(game, player, global);
        expect(game.shoe.seen).toEqual(expect.arrayContaining(known));
        expect(isRecoverableHouseGame(JSON.parse(JSON.stringify(game)), 1000)).toBe(true);
    });

    test("adapts separately to player and shared observations", () => {
        const empty = emptyProfile();
        const aggressive = { actions: 100, raises: 100, calls: 0, folds: 0 };
        const folding = { actions: 100, raises: 0, calls: 0, folds: 100 };
        const baseline = houseLearningRates(empty, empty);
        expect(houseLearningRates(aggressive, empty).aggression).toBeGreaterThan(baseline.aggression);
        expect(houseLearningRates(empty, aggressive).aggression).toBeGreaterThan(baseline.aggression);
        expect(houseLearningRates(folding, empty).foldRate).toBeGreaterThan(baseline.foldRate);
        expect(houseLearningRates(empty, folding).foldRate).toBeGreaterThan(baseline.foldRate);
        expect(houseLearningTactics(aggressive, empty).foldAdjustment).toBeGreaterThan(houseLearningTactics(empty, empty).foldAdjustment);
        expect(houseLearningTactics(empty, folding).bluffChance).toBeGreaterThan(houseLearningTactics(empty, empty).bluffChance);
    });

    test("weighs a plausible opponent range more strongly after a large raise", () => {
        const hole = [{ rank: "A", suit: "♠" }, { rank: "K", suit: "♥" }];
        const board = [{ rank: "2", suit: "♠" }, { rank: "7", suit: "♣" }, { rank: "9", suit: "♦" }];
        const raise = { street: "preflop" as const, move: "raise" as const, facing: true, large: true };
        const pairOrBetter = (observations: typeof raise[]) => 1 -
            (houseOpponentRange(hole, board, observations).find(item => item.label === "High card")?.probability ?? 0);
        expect(pairOrBetter([raise])).toBeGreaterThan(pairOrBetter([]));
        expect(pairOrBetter([raise])).toBeGreaterThan(pairOrBetter([{ ...raise, large: false }]));
    });

    test("weights a past raise using the board visible at the time", () => {
        const hole = [{ rank: "A", suit: "♠" }, { rank: "A", suit: "♥" }];
        const board = [{ rank: "7", suit: "♠" }, { rank: "7", suit: "♥" }, { rank: "2", suit: "♦" }, { rank: "9", suit: "♣" }, { rank: "K", suit: "♦" }];
        const raise = { street: "preflop" as const, move: "raise" as const, facing: true, large: true };
        const trips = (observations: typeof raise[]) =>
            houseOpponentRange(hole, board, observations).find(item => item.label === "Three of a kind")?.probability ?? 0;
        // Weak preflop holdings such as 7-2 only became strong on the later board, so a preflop raise makes them less likely.
        expect(trips([raise])).toBeLessThan(trips([]));
    });

    test("narrows the predicted range using hands this player revealed after the same action", () => {
        const hole = [{ rank: "2", suit: "♠" }, { rank: "3", suit: "♥" }];
        const board = [{ rank: "A", suit: "♣" }, { rank: "K", suit: "♣" }, { rank: "8", suit: "♦" }];
        const bet = { street: "flop" as const, move: "raise" as const, facing: false, large: true };
        const bluffer = emptyProfile();
        bluffer.context = { actions: {}, showdowns: { "flop:unopened:large": {
            weak: { actions: 40, folds: 0, calls: 0, raises: 40 },
            medium: { actions: 0, folds: 0, calls: 0, raises: 0 },
            strong: { actions: 0, folds: 0, calls: 0, raises: 0 },
        } } };
        const highCard = (profile = emptyProfile()) =>
            houseOpponentRange(hole, board, [bet], [], profile).find(item => item.label === "High card")?.probability ?? 0;
        expect(highCard(bluffer)).toBeGreaterThan(highCard());
    });

    test("removes counted cards from equity simulations", () => {
        const hole = [{ rank: "A", suit: "♠" }, { rank: "A", suit: "♥" }];
        const board = [{ rank: "K", suit: "♠" }, { rank: "K", suit: "♥" }, { rank: "8", suit: "♠" }, { rank: "7", suit: "♦" }, { rank: "2", suit: "♥" }];
        const roll = () => 0;
        expect(estimateHouseStrength(hole, board, [], roll)).toBe(0.5);
        expect(estimateHouseStrength(hole, board, [], roll, [{ rank: "A", suit: "♣" }])).toBe(1);
    });

    test("plays the option with the best estimated match outcome", () => {
        const profile = emptyProfile();
        const check = { street: "flop" as const, move: "call" as const, facing: false, large: false };
        const bet = { street: "flop" as const, move: "raise" as const, facing: false, large: true };
        const strong = planFlat(0.9, 0, 100, true, 0.5, profile, profile, check);
        expect(strong.chosen).toEqual(strong.best);
        expect(strong.best.move).toBe("raise");
        expect(strong.options.every(option => option.restricted || option.matchWin <= strong.best.matchWin)).toBe(true);
        expect(flatDecision(0.2, 200, 100, true, 0.5, profile, profile, bet)).toBe("fold");
        expect(flatDecision(0.5, 20, 100, true, 0.5, profile, profile, bet)).not.toBe("fold");
    });

    test("avoids all-in flips with a modest edge even when they maximise chips", () => {
        const caller = { ...emptyProfile(), actions: 200, calls: 200 };
        caller.context = { actions: { "flop:facing": { actions: 200, folds: 0, calls: 200, raises: 0 } }, showdowns: {} };
        const check = { street: "flop" as const, move: "call" as const, facing: false, large: false };
        const plan = planFlat(0.6, 0, 100, true, 0.5, caller, caller, check);
        const allIn = plan.options.find(option => option.target === 500)!;
        expect(allIn.ev).toBeGreaterThan(plan.best.ev);
        expect(plan.best.target).not.toBe(500);
    });

    test("only commits most of its stack when it is close to certain of winning when called", () => {
        const caller = { ...emptyProfile(), actions: 200, calls: 200 };
        caller.context = { actions: { "river:facing": { actions: 200, folds: 0, calls: 200, raises: 0 } }, showdowns: {} };
        const bet = { street: "river" as const, move: "raise" as const, facing: true, large: true };
        const likely = planFlat(0.8, 100, 600, true, 0.5, caller, caller, bet);
        const shove = likely.options.find(option => option.target === 500)!;
        expect(shove.restricted).toBe(true);
        expect(likely.best.restricted).toBeUndefined();
        expect(likely.options.filter(option => option.move === "raise" && option.target! >= 250).every(option => option.restricted)).toBe(true);
        for (const roll of [0, 0.05, 0.11]) expect(planFlat(0.8, 100, 600, true, roll, caller, caller, bet).chosen.restricted).toBeUndefined();
        const nuts = planFlat(1, 100, 600, true, 0.5, caller, caller, bet);
        expect(nuts.options.find(option => option.target === 500)!.restricted).toBeUndefined();
    });

    test("demands a bigger lead for big pots until 30 seconds, then relaxes until the 4-minute limit", () => {
        expect(requiredCertainty(5_000, 30_000, 240_000, 0)).toBe(2.5);
        expect(requiredCertainty(29_000, 30_000, 240_000, 1)).toBe(4);
        expect(requiredCertainty(135_000, 30_000, 240_000, 1)).toBeCloseTo(2.5);
        expect(requiredCertainty(240_000, 30_000, 240_000, 0.3)).toBe(1);
    });

    test("mixes in close alternatives now and then, but a roll of 1 always plays the best move", () => {
        const profile = emptyProfile();
        const check = { street: "flop" as const, move: "call" as const, facing: false, large: false };
        const rolls = Array.from({ length: 100 }, (_, i) => i / 100);
        const plans = rolls.map(roll => planFlat(0.5, 0, 100, true, roll, profile, profile, check));
        const mixed = plans.filter(plan => plan.mixed);
        expect(mixed.length).toBeGreaterThan(0);
        expect(mixed.length).toBeLessThan(30);
        for (const plan of mixed) {
            expect(plan.mix).toBe("mix");
            expect(plan.chosen.move === plan.best.move && plan.chosen.target === plan.best.target).toBe(false);
            expect(plan.chosen.matchWin).toBeGreaterThan(plan.best.matchWin - 0.02);
        }
        expect(planFlat(0.5, 0, 100, true, 1, profile, profile, check).mixed).toBe(false);
    });

    test("sometimes slow-plays a strong hand, more often against aggressive players", () => {
        const check = { street: "flop" as const, move: "call" as const, facing: false, large: false };
        const passive = { ...emptyProfile(), actions: 100, calls: 100 };
        const aggressive = { ...emptyProfile(), actions: 100, raises: 100 };
        const traps = (profile: ReturnType<typeof emptyProfile>) => Array.from({ length: 100 }, (_, i) =>
            planSpot(0.9, {}, i / 100, profile, profile, check)).filter(plan => plan.mix === "trap");
        expect(traps(aggressive).length).toBeGreaterThan(traps(passive).length);
        const trap = traps(aggressive)[0];
        expect(trap.best.move).toBe("raise");
        expect(trap.chosen.label).toBe("Check");
        expect(trap.notes.some(note => note.startsWith("Trapping"))).toBe(true);
        // No slow-play on the river, where checking just gives up value.
        expect(planSpot(0.9, { street: "river" }, 0, aggressive, aggressive, { ...check, street: "river" }).mix).toBeUndefined();
    });

    test("bluffs weak hands at a balanced rate, but not against a player who never folds", () => {
        const check = { street: "flop" as const, move: "call" as const, facing: false, large: false };
        const caller = emptyProfile();
        for (let i = 0; i < 200; i++) recordAction(caller, { street: "flop", facing: true, large: false, move: "call" });
        const bluffs = (profile: ReturnType<typeof emptyProfile>) => Array.from({ length: 100 }, (_, i) =>
            planSpot(0.1, {}, i / 100, profile, emptyProfile(), check)).filter(plan => plan.chosen.move === "raise");
        const neutral = bluffs(emptyProfile());
        expect(neutral.length).toBeGreaterThan(5);
        expect(neutral.length).toBeLessThan(40);
        expect(neutral.every(plan => plan.best.move === "call" && (plan.mix === "bluff" || plan.mix === "mix"))).toBe(true);
        expect(neutral.filter(plan => plan.mix === "bluff").length).toBeGreaterThan(5);
        expect(bluffs(caller)).toHaveLength(0);
    });

    test("bluffs more and notes the leak against players who fold too much", () => {
        const check = { street: "flop" as const, move: "call" as const, facing: false, large: false };
        const folder = emptyProfile();
        for (let i = 0; i < 200; i++) recordAction(folder, { street: "flop", facing: true, large: false, move: "fold" });
        const exploited = planSpot(0.1, {}, 1, folder, emptyProfile(), check);
        const neutral = planSpot(0.1, {}, 1, emptyProfile(), emptyProfile(), check);
        expect(exploited.foldRate).toBeGreaterThan(neutral.foldRate);
        expect(exploited.best.move).toBe("raise");
        expect(neutral.best.move).toBe("call");
        expect(exploited.notes.some(note => note.includes("bluffing more"))).toBe(true);
    });

    test("uses how the player answers re-raises when raising over their bet", () => {
        const bet = { street: "flop" as const, move: "raise" as const, facing: false, large: false };
        const quitter = emptyProfile();
        for (let i = 0; i < 40; i++) recordAction(quitter, { street: "flop", facing: true, large: false, move: "fold", reraised: true });
        const spot = { call: 50, current: 50, opponentBet: 50, pot: 150 };
        const reraise = (profile: ReturnType<typeof emptyProfile>) =>
            planSpot(0.3, spot, 1, profile, emptyProfile(), bet).options.find(option => option.move === "raise")!.foldChance;
        expect(reraise(quitter)).toBeGreaterThan(reraise(emptyProfile()));
        expect(planSpot(0.3, spot, 1, quitter, emptyProfile(), bet).notes.some(note => note.includes("re-raised"))).toBe(true);
    });

    test("considers several bet sizes, including an overbet, when stacks are deep", () => {
        const check = { street: "flop" as const, move: "call" as const, facing: false, large: false };
        const raises = planSpot(0.6, {}, 1, emptyProfile(), emptyProfile(), check).options.filter(option => option.move === "raise");
        expect(raises.map(option => option.target)).toEqual([20, 33, 50, 75, 100, 150, 2000]);
    });

    test("plays push-or-fold preflop with short stacks, where all-ins need no special certainty", () => {
        const call = { street: "preflop" as const, move: "call" as const, facing: true, large: false };
        const short = planSpot(0.55, { street: "preflop", call: 10, current: 20, botBet: 10, opponentBet: 20, pot: 30, cap: 200, stack: 190 }, 1, emptyProfile(), emptyProfile(), call);
        const raises = short.options.filter(option => option.move === "raise");
        expect(raises.map(option => option.target)).toEqual([200]);
        expect(raises[0].restricted).toBeUndefined();
        expect(short.depth).toBe(10);
        expect(short.best.target).toBe(200);
        expect(short.notes[0]).toContain("push-or-fold");
        const deep = planSpot(0.55, { street: "preflop", call: 10, current: 20, botBet: 10, opponentBet: 20, pot: 30 }, 1, emptyProfile(), emptyProfile(), call);
        expect(deep.options.find(option => option.target === 2000)!.restricted).toBe(true);
        expect([allInEquityNeeded(8), allInEquityNeeded(26), allInEquityNeeded(40), allInEquityNeeded(undefined)]).toEqual([0, 0.7, 0.9, 0.9]);
    });

    test("looks ahead to later betting rounds: draws gain, vulnerable leads lose", () => {
        const bet = { street: "flop" as const, move: "raise" as const, facing: true, large: false };
        const spot = { call: 50, current: 50, opponentBet: 50, pot: 150 };
        const call = (botRank: number, street: "flop" | "river" = "flop") =>
            planSpot(0.3, { ...spot, botRank, street }, 1, emptyProfile(), emptyProfile(), bet).options.find(option => option.move === "call")!;
        // Behind every hand now (a draw): hitting gets paid on later streets.
        expect(call(-1).future).toBeGreaterThan(0);
        expect(call(-1).ev).toBeGreaterThan(call(-1, "river").ev);
        // Ahead of every hand now, but outdrawn 70% of the time: it pays off when it gets outdrawn.
        expect(call(1000).future).toBeLessThan(0);
        expect(call(-1, "river").future).toBeUndefined();
    });

    test("splits an all-in tie without losing chips", () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const game = newHouseGame(100, player, global);
        game.stage = "river";
        game.turn = 0;
        game.board = ["10", "J", "Q", "K", "A"].map(rank => ({ rank, suit: "♠" }));
        game.seats[0] = { chips: 10, bet: 90, total: 90, acted: false, hole: [{ rank: "2", suit: "♠" }, { rank: "3", suit: "♥" }] };
        game.seats[1] = { chips: 0, bet: 100, total: 100, acted: true, hole: [{ rank: "4", suit: "♣" }, { rank: "5", suit: "♦" }] };
        playHouseAction(game, "call", undefined, player, global);
        expect(game.stage).toBe("between");
        expect(game.seats.map(seat => seat.chips)).toEqual([100, 100]);
        expect(game.message).toBe("The hand is tied: both have royal flush; the pot is split.");
        expect(houseGameView(game).showdown).toMatchObject({ winner: "split", player: { description: "Royal flush" }, bot: { cards: game.board } });
        expect(houseGameView(game).pot).toBe(0);
        expect(houseGameView(game).bot.hole).toHaveLength(2);
    });

    test("returns an unmatched all-in bet before awarding the pot", () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const game = newHouseGame(75, player, global);
        game.stage = "river";
        game.turn = 0;
        game.board = [{ rank: "2", suit: "♠" }, { rank: "3", suit: "♥" }, { rank: "4", suit: "♣" }, { rank: "8", suit: "♦" }, { rank: "9", suit: "♠" }];
        game.seats[0] = { chips: 10, bet: 40, total: 40, acted: false, hole: [{ rank: "A", suit: "♠" }, { rank: "A", suit: "♥" }] };
        game.seats[1] = { chips: 9850, bet: 100, total: 100, acted: true, hole: [{ rank: "K", suit: "♣" }, { rank: "K", suit: "♦" }] };
        const dealt = [...game.board, ...game.seats.flatMap(seat => seat.hole)];
        game.deck = POKER_RANKS.flatMap(rank => POKER_SUITS.map(suit => ({ rank, suit })))
            .filter(card => !dealt.some(used => used.rank === card.rank && used.suit === card.suit));
        playHouseAction(game, "call", undefined, player, global);
        expect(game.seats.map(seat => seat.chips)).toEqual([100, 9900]);
        expect(game.stage).toBe("between");
        expect(game.message).toBe("You win the hand: your pair of Aces beats Prestigious's pair of Kings.");
        expect(game.showdown).toMatchObject({ winner: "player", player: { cards: game.seats[0].hole }, bot: { cards: game.seats[1].hole } });
        expect(isRecoverableHouseGame(game, 75)).toBe(true);
        nextHouseHand(game, player, global);
        expect(game.showdown).toBeUndefined();
    });

    test("runs out the board when a blind is already all-in and no call is needed", () => {
        const player = emptyProfile();
        const global = emptyProfile();
        const game = newHouseGame(100, player, global);
        game.stage = "between";
        game.seats[0].chips = 1;
        game.seats[1].chips = 199;
        game.dealer = 1;
        nextHouseHand(game, player, global);
        expect(["between", "finished"]).toContain(game.stage);
        expect(game.board).toHaveLength(5);
        expect(game.seats[0].chips + game.seats[1].chips).toBe(200);
    });
});

function houseBotToActForTest(game: ReturnType<typeof newHouseGame>) {
    return game.stage === "preflop" && game.turn === 0;
}
