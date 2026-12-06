import { describe, expect, test } from "vitest";
import { bestHand, compareScores, currentHandName, describeHand, estimatePokerEquity, showdownWinners, type PokerCard } from "../src/game/casino/pokerHands.js";

const card = (rank: string, suit: string): PokerCard => ({ rank, suit });

describe("poker hand and equity calculations", () => {
    test("labels current hands before and after the flop", () => {
        expect(currentHandName([])).toBeNull();
        expect(currentHandName([card("A", "♠"), card("K", "♥")])).toBe("High card");
        expect(currentHandName([card("A", "♠"), card("A", "♥")])).toBe("Pair");
        expect(currentHandName([card("A", "♠"), card("A", "♥"), card("K", "♠"), card("K", "♥")])).toBe("Two pair");
        expect(currentHandName([card("A", "♠"), card("2", "♠"), card("3", "♠"), card("4", "♠"), card("5", "♠"), card("K", "♥")])).toBe("Straight flush");
        expect(compareScores(bestHand([card("A", "♠"), card("2", "♠"), card("3", "♠"), card("4", "♠"), card("5", "♠")]),
            bestHand([card("2", "♥"), card("3", "♥"), card("4", "♥"), card("5", "♥"), card("6", "♥")]))).toBeLessThan(0);
    });

    test("describes the best hand and the cards that make it", () => {
        const parse = (cards: string) => cards.split(" ").map(text => card(text.slice(0, -1), text.slice(-1)));
        const key = (cards: PokerCard[]) => cards.map(item => `${item.rank}${item.suit}`).sort().join(" ");
        const expectHand = (cards: string, description: string, making: string) => {
            const result = describeHand(parse(cards));
            expect([result.description, key(result.cards)]).toEqual([description, key(parse(making))]);
        };
        expectHand("A♠ 9♥ 7♦ 4♣ 2♠ 3♥ 10♦", "High card, Ace", "A♠");
        expectHand("K♠ K♥ 7♦ 4♣ 2♠ 9♥ 10♦", "Pair of Kings", "K♠ K♥");
        expectHand("K♠ K♥ 5♦ 5♣ 2♠ 2♥ A♦", "Two pair, Kings and Fives", "K♠ K♥ 5♦ 5♣");
        expectHand("7♠ 7♥ 7♦ 4♣ 2♠ 9♥ K♦", "Three of a kind, Sevens", "7♠ 7♥ 7♦");
        expectHand("A♠ 2♥ 3♦ 4♣ 5♠ 9♥ K♦", "Straight, Five high", "A♠ 2♥ 3♦ 4♣ 5♠");
        expectHand("A♥ 2♥ 9♥ 4♥ 6♥ 3♥ K♦", "Flush, Ace high", "A♥ 9♥ 4♥ 6♥ 3♥");
        expectHand("K♠ K♥ K♦ 5♣ 5♠ 9♥ 2♦", "Full house, Kings over Fives", "K♠ K♥ K♦ 5♣ 5♠");
        expectHand("Q♠ Q♥ Q♦ Q♣ 5♠ 9♥ 2♦", "Four of a kind, Queens", "Q♠ Q♥ Q♦ Q♣");
        expectHand("5♠ 6♠ 7♠ 8♠ 9♠ 9♥ 2♦", "Straight flush, Nine high", "5♠ 6♠ 7♠ 8♠ 9♠");
        expectHand("10♠ J♠ Q♠ K♠ A♠ 9♥ 2♦", "Royal flush", "10♠ J♠ Q♠ K♠ A♠");
    });

    test("showdown and equity split ties and exclude folded players", () => {
        const board = ["10", "J", "Q", "K", "A"].map(rank => card(rank, "♠"));
        const players = [
            { id: "one", hole: [card("2", "♥"), card("3", "♥")], folded: false },
            { id: "two", hole: [card("4", "♥"), card("5", "♥")], folded: false },
            { id: "folded", hole: [card("6", "♥"), card("7", "♥")], folded: true },
        ];
        expect(showdownWinners(players, board)).toEqual(["one", "two"]);
        expect(estimatePokerEquity(players, board)).toEqual({ one: 50, two: 50 });
    });

    test("samples remaining cards without using folded cards or duplicating a board card", () => {
        const players = [
            { id: "one", hole: [card("A", "♠"), card("A", "♥")], folded: false },
            { id: "two", hole: [card("K", "♠"), card("K", "♥")], folded: false },
            { id: "folded", hole: [card("2", "♣"), card("3", "♣")], folded: true },
        ];
        const board = [card("4", "♣"), card("5", "♣"), card("6", "♦"), card("7", "♦")];
        const rollSizes: number[] = [];
        const equity = estimatePokerEquity(players, board, 10, max => { rollSizes.push(max); return 0; });
        expect(rollSizes).toEqual(Array(10).fill(42));
        expect(equity.one + equity.two).toBe(100);
        expect(equity).not.toHaveProperty("folded");
    });

    test("gives the stronger hand full equity on a complete board", () => {
        const players = [
            { id: "aces", hole: [card("A", "♠"), card("A", "♥")], folded: false },
            { id: "kings", hole: [card("K", "♠"), card("K", "♥")], folded: false },
        ];
        const board = [card("2", "♣"), card("5", "♦"), card("7", "♥"), card("9", "♣"), card("J", "♠")];
        expect(showdownWinners(players, board)).toEqual(["aces"]);
        expect(estimatePokerEquity(players, board)).toEqual({ aces: 100, kings: 0 });
    });
});
