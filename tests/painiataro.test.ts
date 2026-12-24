import { describe, expect, test } from "vitest";
import {
    continuePainiataroRun,
    choosePainiataroBoss,
    activatePainiataroPower,
    buyPainiataroPower,
    createPainiataroRun,
    painiataroNextQuota,
    painiataroPrizeIncrement,
    painiataroBossOffer,
    PAINIATARO_POWER_CARDS,
    painiataroQuotaMultiplier,
    painiataroPayout,
    playPainiataroTurn,
    preparePainiataroShop,
    skipPainiataroShop,
    skinPainiataroPower,
    scorePainiataroCards,
    type PainiataroCard,
    type PainiataroPowerKey,
} from "../src/game/casino/painiataro.js";

const cards = (ranks: string[]): PainiataroCard[] =>
    ranks.map((rank, index) => ({
        id: `${rank}-${index}`,
        rank: rank as PainiataroCard["rank"],
        suit: index === 0 ? "♠" : "♥",
    }));

const sameSuit = (ranks: string[]): PainiataroCard[] =>
    ranks.map((rank, index) => ({
        id: `${rank}-${index}`,
        rank: rank as PainiataroCard["rank"],
        suit: "♠",
    }));

describe("Painiataro scoring", () => {
    test.each([
        [cards(["A"]), "High Card", 16],
        [cards(["K", "K"]), "Pair", 68],
        [cards(["3", "3", "8", "8"]), "Two Pair", 126],
        [cards(["Q", "Q", "Q"]), "Three of a Kind", 252],
        [cards(["2", "3", "4", "5", "6"]), "Straight", 300],
        [sameSuit(["2", "4", "7", "9", "J"]), "Flush", 492],
        [cards(["K", "K", "K", "9", "9"]), "Full House", 798],
        [cards(["7", "7", "7", "7"]), "Four of a Kind", 784],
        [sameSuit(["4", "5", "6", "7", "8"]), "Straight Flush", 990],
        [sameSuit(["10", "J", "Q", "K", "A"]), "Royal Flush", 1386],
    ])("scores %s as %s", (selected, name, score) => {
        expect(scorePainiataroCards(selected)).toMatchObject({ name, score });
    });

    test("reports only cards that form the made hand", () => {
        const pair = scorePainiataroCards(cards(["A", "A", "9", "4"]));
        expect(pair.scoringCards.map(card => card.rank)).toEqual(["A", "A"]);
        expect(pair.cardTotal).toBe(22);
        const highCard = scorePainiataroCards(cards(["K", "8", "3"]));
        expect(highCard.scoringCards.map(card => card.rank)).toEqual(["K"]);
        expect(highCard.cardTotal).toBe(12);
    });

    test("allows an ace-low and ace-high straight with the ace valued for the straight", () => {
        const low = scorePainiataroCards(cards(["A", "2", "3", "4", "5"]));
        expect(low).toMatchObject({ name: "Straight", cardTotal: 15, score: 275 });
        const high = scorePainiataroCards(cards(["10", "J", "Q", "K", "A"]));
        expect(high).toMatchObject({ name: "Straight", cardTotal: 54, score: 470 });
    });

    test("recognizes ace-low straight flushes but keeps ace-high royal flushes", () => {
        expect(scorePainiataroCards(sameSuit(["A", "2", "3", "4", "5"])))
            .toMatchObject({ name: "Straight Flush", cardTotal: 15, score: 855 });
        expect(scorePainiataroCards(sameSuit(["10", "J", "Q", "K", "A"])))
            .toMatchObject({ name: "Royal Flush", cardTotal: 54, score: 1386 });
    });
});

describe("Painiataro progression", () => {
    test("uses the quota multiplier schedule", () => {
        expect([1, 3, 4, 6, 7, 10].map(painiataroQuotaMultiplier)).toEqual([
            1.05, 1.05, 1.055, 1.055, 1.06, 1.065,
        ]);
    });

    test("ramps the prize multiplier gently when quota scaling increases", () => {
        expect([1.05, 1.055, 1.06].map(painiataroPrizeIncrement))
            .toEqual([0.02, 0.0225, 0.025]);
        const run = createPainiataroRun(100, 900);
        for (let round = 1; round < 4; round++) {
            run.phase = "round-cleared";
            continuePainiataroRun(run);
        }
        expect(run.prizeMultiplier).toBe(1.1325);
    });

    test("starts at the rules' round one quota and total-return multiplier", () => {
        const run = createPainiataroRun(100, 900);
        expect(run.hand).toHaveLength(8);
        expect(run.deck).toHaveLength(44);
        expect(new Set(run.hand.map((card) => card.id))).toHaveLength(8);
        expect(run.quota).toBe(325);
        expect(run.quotaMultiplier).toBe(1.05);
        expect(run.prizeMultiplier).toBe(1.07);
        expect(run.discardsUsed).toBe(0);
    });

    test("keeps the full deck available after scoring and discarding cards", () => {
        const run = createPainiataroRun(100, 900);
        const fullDeck = run.deckCards!.map(card => card.id);
        const scored = run.hand[0].id;
        const discarded = run.hand[1].id;
        playPainiataroTurn(run, "score", [scored]);
        playPainiataroTurn(run, "discard", [discarded]);
        expect(run.deckCards!.map(card => card.id)).toEqual(fullDeck);
        expect(run.deckCards).toHaveLength(52);
        expect(run.deckCards!.some(card => card.id === scored)).toBe(true);
        expect(run.deckCards!.some(card => card.id === discarded)).toBe(true);
    });

    test("adds a random 20 percent boss challenge every third round and rewards clearing it", () => {
        const run = createPainiataroRun(100, 900);
        for (let round = 1; round < 3; round++) {
            run.phase = "round-cleared";
            continuePainiataroRun(run);
        }
        expect(run.phase).toBe("boss-select");
        expect(run.bossOffers).toHaveLength(2);
        expect(new Set(run.bossOffers!.map(boss => boss.kind)).size).toBe(2);
        expect(run.quota).toBe(430);
        choosePainiataroBoss(run, run.bossOffers![0].kind);
        run.boss = { kind: "short-hands", name: "The Hourglass", description: "" };
        expect(run.phase).toBe("playing");
        expect(run.hand).toHaveLength(8);
        run.roundScore = run.quota - 1;
        playPainiataroTurn(run, "score", [run.hand[0].id, run.hand[1].id]);
        expect(run.prizeMultiplier).toBe(1.21);
        expect(run.phase).toBe("checkpoint");
    });

    test.each([
        ["one-discard", "Easy", 0.02],
        ["short-hands", "Medium", 0.1],
        ["no-pairs", "Hard", 0.2],
    ] as const)("awards the displayed %s boss reward only on clearing the quota", (kind, difficulty, reward) => {
        const run = createPainiataroRun(100, 900);
        run.round = 3;
        run.phase = "boss-select";
        run.bossOffers = [{ kind, name: "Boss", description: "" }];
        expect(painiataroBossOffer(run.bossOffers[0])).toMatchObject({ difficulty, reward });
        choosePainiataroBoss(run, kind);
        expect(run.boss).toMatchObject({ difficulty, reward });
        const initialMultiplier = run.prizeMultiplier;
        run.hand = [{ id: "ace", rank: "A", suit: "♠" }];
        run.quota = 1;
        playPainiataroTurn(run, "score", ["ace"]);
        expect(run.phase).toBe("checkpoint");
        expect(run.prizeMultiplier).toBeCloseTo(initialMultiplier + reward);
    });

    test("preserves the original reward for an already active boss from a saved run", () => {
        const run = createPainiataroRun(100, 900);
        run.round = 3;
        run.boss = { kind: "face-tax", name: "The Tithe", description: "" };
        run.quota = 1;
        const initialMultiplier = run.prizeMultiplier;
        playPainiataroTurn(run, "score", [run.hand[0].id]);
        expect(run.prizeMultiplier).toBeCloseTo(initialMultiplier + 0.1);
    });

    test("does not award a boss reward on a lost round", () => {
        const run = createPainiataroRun(100, 900);
        run.boss = painiataroBossOffer({ kind: "one-hand", name: "The Miser", description: "" });
        run.quota = 1_000_000;
        const initialMultiplier = run.prizeMultiplier;
        playPainiataroTurn(run, "score", [run.hand[0].id]);
        expect(run.phase).toBe("lost");
        expect(run.prizeMultiplier).toBe(initialMultiplier);
    });

    test("limits normal discards against The Hoarder", () => {
        const run = createPainiataroRun(100, 900);
        run.boss = { kind: "one-discard", name: "The Hoarder", description: "" };
        playPainiataroTurn(run, "discard", [run.hand[0].id]);
        expect(() => playPainiataroTurn(run, "discard", [run.hand[0].id]))
            .toThrow("only discard 1");
    });

    test("The Divider blocks pairs and two pairs, including companion bonuses, but not other hands", () => {
        const boss = { kind: "no-pairs" as const, name: "The Divider", description: "" };
        const powers = [{ key: "burrowbuck" as const }, { key: "coinling" as const }];
        expect(scorePainiataroCards(cards(["A", "A"]), powers, boss).score).toBe(0);
        expect(scorePainiataroCards(cards(["A", "A", "K", "K"]), powers, boss).score).toBe(0);
        expect(scorePainiataroCards(cards(["A", "A", "A"]), powers, boss).score).toBeGreaterThan(0);
    });

    test("enforces each boss modifier", () => {
        const run = createPainiataroRun(100, 900);
        run.boss = { kind: "short-hands", name: "The Hourglass", description: "" };
        run.roundScore = 0;
        run.quota = 1_000_000;
        playPainiataroTurn(run, "score", [run.hand[0].id]);
        playPainiataroTurn(run, "score", [run.hand[0].id]);
        expect(run.phase).toBe("lost");

        const small = createPainiataroRun(100, 900);
        small.boss = { kind: "small-hand", name: "The Gatekeeper", description: "" };
        expect(() => playPainiataroTurn(small, "score", small.hand.slice(0, 5).map(card => card.id)))
            .toThrow("Select between 1 and 4");

        const locked = createPainiataroRun(100, 900);
        locked.boss = { kind: "no-discards", name: "The Lockbox", description: "" };
        expect(() => playPainiataroTurn(locked, "discard", [locked.hand[0].id]))
            .toThrow("You can only discard 0");

        const large = createPainiataroRun(100, 900);
        large.boss = { kind: "large-hand", name: "The Architect", description: "" };
        expect(() => playPainiataroTurn(large, "score", large.hand.slice(0, 2).map(card => card.id)))
            .toThrow("Select between 3 and 5");

        const color = createPainiataroRun(100, 900);
        color.boss = { kind: "one-color", name: "The Splitter", description: "" };
        color.hand = [
            { id: "x", rank: "2", suit: "♠" }, { id: "y", rank: "3", suit: "♥" },
        ];
        expect(() => playPainiataroTurn(color, "score", ["x", "y"]))
            .toThrow("same color");
    });

    test("applies scoring boss penalties", () => {
        const face = cards(["J", "J"]);
        expect(scorePainiataroCards(face, [], {
            kind: "face-tax", name: "The Tithe", description: "",
        }).cardTotal).toBe(10);
        const ace = scorePainiataroCards(cards(["A"]), [], {
            kind: "no-high-card", name: "The Judge", description: "",
        });
        expect(ace.score).toBe(0);
        const red = [
            { id: "8♥", rank: "8" as const, suit: "♥" as const },
            { id: "8♥2", rank: "8" as const, suit: "♥" as const },
        ];
        expect(scorePainiataroCards(red, [], {
            kind: "red-penalty", name: "The Crimson", description: "",
        }).cardTotal).toBe(12);
        const judgeScore = scorePainiataroCards(cards(["A"]), [], {
            kind: "half-score", name: "The Judge", description: "",
        });
        expect(judgeScore.score).toBe(8);
    });

    test("uses four distinct suit colors and adds the new boss restrictions", () => {
        const suitBoss = createPainiataroRun(100, 900);
        suitBoss.boss = { kind: "one-color", name: "The Splitter", description: "" };
        suitBoss.hand = [
            { id: "spade", rank: "2", suit: "♠" },
            { id: "club", rank: "3", suit: "♣" },
        ];
        expect(() => playPainiataroTurn(suitBoss, "score", ["spade", "club"]))
            .toThrow("same color");

        const faceBoss = createPainiataroRun(100, 900);
        faceBoss.boss = { kind: "face-ban", name: "The Mute", description: "" };
        faceBoss.hand = [{ id: "king", rank: "K", suit: "♠" }];
        expect(() => playPainiataroTurn(faceBoss, "score", ["king"]))
            .toThrow("face cards");

        const oneHandBoss = createPainiataroRun(100, 900);
        oneHandBoss.boss = { kind: "one-hand", name: "The Miser", description: "" };
        expect(() => {
            oneHandBoss.quota = 1_000_000;
            playPainiataroTurn(oneHandBoss, "score", [oneHandBoss.hand[0].id]);
        }).not.toThrow();
        expect(oneHandBoss.phase).toBe("lost");
    });

    test("skins one owned companion at the round 30 checkpoint and removes its card", () => {
        const run = createPainiataroRun(100, 900);
        run.round = 30;
        run.phase = "checkpoint";
        run.powers = [{ key: "burrowbuck" }];
        expect(() => skinPainiataroPower(run, "coinling")).toThrow("owned companion");
        skinPainiataroPower(run, "burrowbuck");
        expect(run.powers).toEqual([]);
        expect(run.pelts).toEqual(["burrowbuck"]);
        expect(run.peltUsed).toBe(true);
        expect(() => skinPainiataroPower(run, "burrowbuck")).toThrow("once per run");
        expect(scorePainiataroCards(cards(["A"]), run.pelts!.map(key => ({ key }))).score)
            .toBe(scorePainiataroCards(cards(["A"])).score + 14);
    });

    test.each(["playing", "round-cleared", "checkpoint", "boss-select"] as const)(
        "allows the unused pelt at round 31 during %s and deducts half the current payout",
        phase => {
            const run = createPainiataroRun(101, 900);
            run.round = 31;
            run.phase = phase;
            run.powers = [{ key: "shellbit" }];
            const before = painiataroPayout(run);
            skinPainiataroPower(run, "shellbit");
            expect(painiataroPayout(run)).toBe(before - Math.ceil(before / 2));
            expect(run.powers).toEqual([]);
            expect(run.pelts).toEqual(["shellbit"]);
            expect(() => skinPainiataroPower(run, "shellbit")).toThrow("once per run");
        },
    );

    test("rejects skinning before round 30 or after a run ends without charging", () => {
        const run = createPainiataroRun(100, 900);
        run.powers = [{ key: "shellbit" }];
        const before = painiataroPayout(run);
        run.round = 29;
        expect(() => skinPainiataroPower(run, "shellbit")).toThrow("from round 30");
        run.round = 30;
        run.phase = "lost";
        expect(() => skinPainiataroPower(run, "shellbit")).toThrow("from round 30");
        expect(painiataroPayout(run)).toBe(before);
        expect(run.peltUsed).toBeUndefined();
    });

    test("rejects skinning when the pot is empty without consuming the opportunity", () => {
        const run = createPainiataroRun(100, 900);
        run.round = 30;
        run.powers = [{ key: "shellbit" }];
        run.powerSpent = painiataroPayout(run);
        expect(() => skinPainiataroPower(run, "shellbit")).toThrow("cannot be settled safely");
        expect(run.peltUsed).toBeUndefined();
        expect(run.pelts).toBeUndefined();
    });

    test("adds deck-granting pelt cards immediately during an active round", () => {
        const run = createPainiataroRun(100, 900);
        run.round = 30;
        run.powers = [{ key: "cloverhop" }];
        skinPainiataroPower(run, "cloverhop");
        expect(run.deck).toHaveLength(47);
        expect(run.deckCards).toHaveLength(55);
        expect(run.deck.filter(card => card.id.startsWith("extra-"))).toHaveLength(3);
    });

    test("applies an active Rippletail pelt immediately without losing the boss quota", () => {
        const run = createPainiataroRun(100, 900);
        run.round = 30;
        run.powers = [{ key: "rippletail", rippleRound: 30 }];
        run.boss = { kind: "face-tax", name: "The Tithe", description: "" };
        run.baseQuota = 1000;
        run.quota = 900;
        skinPainiataroPower(run, "rippletail");
        expect(run.quota).toBe(900);
        expect(run.powers).toEqual([]);
        expect(run.peltRippleRounds).toEqual([30]);
    });

    test("activates a skinned Sootsqueak from its pelt", () => {
        const run = createPainiataroRun(100, 900);
        run.round = 30;
        run.powers = [{ key: "sootsqueak" }];
        skinPainiataroPower(run, "sootsqueak");
        activatePainiataroPower(run, "sootsqueak", [run.hand[0].id]);
        expect(run.powers).toEqual([]);
        expect(run.peltUsesUsed).toBe(1);
        expect(() => activatePainiataroPower(run, "sootsqueak", [run.hand[0].id]))
            .toThrow("already been used");
    });

    test("activates an unused Rippletail pelt", () => {
        const run = createPainiataroRun(100, 900);
        run.round = 30;
        run.powers = [{ key: "rippletail" }];
        skinPainiataroPower(run, "rippletail");
        activatePainiataroPower(run, "rippletail", []);
        expect(run.powers).toEqual([]);
        expect(run.peltRippleRounds).toEqual([30]);
        expect(run.quota).toBe(225);
    });

    test("score advances rounds and checkpointing follows every third round", () => {
        const run = createPainiataroRun(100, 900);
        for (let round = 1; round <= 2; round++) {
            run.roundScore = run.quota - 1;
            playPainiataroTurn(run, "score", [run.hand[0].id]);
            expect(run.round).toBe(round);
            expect(run.phase).toBe("round-cleared");
            continuePainiataroRun(run);
            expect(run.round).toBe(round + 1);
        }
        expect(run.quota).toBe(430);
        expect(run.phase).toBe("boss-select");
        choosePainiataroBoss(run, run.bossOffers!.find(boss => boss.kind === "short-hands")?.kind
            ?? run.bossOffers![0].kind);
        run.boss = { kind: "short-hands", name: "The Hourglass", description: "" };
        run.roundScore = run.quota - 1;
        playPainiataroTurn(run, "score", [run.hand[0].id]);
        expect(run.phase).toBe("checkpoint");
        expect(run.round).toBe(3);
        buyPainiataroPower(run, run.powerOffers![0], undefined);
        expect(run.prizeMultiplier).toBe(1.21);
        continuePainiataroRun(run);
        expect(run.round).toBe(4);
        expect(run.quota).toBe(378);
        expect(run.quotaMultiplier).toBe(1.055);
    });

    describe("Painiataro power cards", () => {
        test("adds suit and rank chips before the hand multiplier and Burrowbuck afterward", () => {
            const selected: PainiataroCard[] = [
                { id: "J♠", rank: "J", suit: "♠" },
                { id: "J♥", rank: "J", suit: "♥" },
                { id: "A♠", rank: "A", suit: "♠" },
            ];
            const score = scorePainiataroCards(selected, [
                { key: "shellbit" }, { key: "lichenling" }, { key: "daisydot" }, { key: "burrowbuck" },
            ]);
            expect(score.scoringCards.map(card => card.rank)).toEqual(["J", "J"]);
            expect(score.cardTotal).toBe(110);
            expect(score.score).toBe(268);
        });

        test.each([
            ["acornip", "♣"], ["drizzletoad", "♦"], ["snugglemole", "♥"],
        ] as const)("%s boosts only its suit", (key, suit) => {
            const selected: PainiataroCard[] = [
                { id: "a", rank: "2", suit }, { id: "b", rank: "2", suit: "♠" },
            ];
            expect(scorePainiataroCards(selected, [{ key }]).cardTotal).toBe(34);
        });

        test("applies uncommon chip, mult, and final-score effects", () => {
            const selected: PainiataroCard[] = [
                { id: "J♠", rank: "J", suit: "♠" },
                { id: "J♠2", rank: "J", suit: "♠" },
                { id: "A♥", rank: "A", suit: "♥" },
            ];
            const doubled = scorePainiataroCards(selected, [{ key: "crestbeak" }]);
            expect(doubled.cardTotal).toBe(40);
            expect(doubled.score).toBe(100);

            const multiplied = scorePainiataroCards(selected, [
                { key: "saffronnewt" }, { key: "cindermink" }, { key: "coinling" },
            ]);
            expect(multiplied.cardTotal).toBe(20);
            expect(multiplied.score).toBe(792);
        });

        test("doubles all added chips on matching scoring cards before multiplying the hand", () => {
            const selected: PainiataroCard[] = [
                { id: "J♠", rank: "J", suit: "♠" },
                { id: "J♥", rank: "J", suit: "♥" },
                { id: "A♠", rank: "A", suit: "♠" },
            ];
            const powers: PainiataroPower[] = [
                { key: "crestbeak" }, { key: "shellbit" }, { key: "lichenling" }, { key: "burrowbuck" },
            ];
            const score = scorePainiataroCards(selected, powers);
            expect(score.cardTotal).toBe(180);
            expect(score.score).toBe(408);
            expect(scorePainiataroCards(selected, powers, {
                kind: "face-tax", name: "The Tithe", description: "",
            }).cardTotal).toBe(165);
        });

        test("doubles ace bonuses using the low ace value in a straight", () => {
            const selected: PainiataroCard[] = [
                { id: "A♠", rank: "A", suit: "♠" },
                { id: "2♥", rank: "2", suit: "♥" },
                { id: "3♣", rank: "3", suit: "♣" },
                { id: "4♦", rank: "4", suit: "♦" },
                { id: "5♠", rank: "5", suit: "♠" },
            ];
            const score = scorePainiataroCards(selected, [{ key: "tidepincer" }, { key: "daisydot" }]);
            expect(score.cardTotal).toBe(76);
            expect(score.score).toBe(580);
        });

        test("offers rarer uncommon powers after common powers are owned", () => {
            const run = createPainiataroRun(100, 900);
            run.phase = "checkpoint";
            run.powers = [
                "burrowbuck", "rippletail", "sootsqueak", "shellbit", "acornip",
                "drizzletoad", "snugglemole", "lichenling", "daisydot", "cloverhop",
                "spriggle", "fuzzlet", "pebblepup",
            ].map(key => ({ key: key as PainiataroPowerKey }));
            preparePainiataroShop(run);
            expect(run.powerOffers).toHaveLength(3);
            expect(run.powerOffers!.every(key =>
                PAINIATARO_POWER_CARDS[key].rarity === "Uncommon")).toBe(true);
        });

        test("offers three distinct unowned cards and requires one purchase before continuing", () => {
            const run = createPainiataroRun(100, 900);
            run.round = 3;
            run.roundScore = run.quota - 1;
            run.powers = [{ key: "burrowbuck" }];
            playPainiataroTurn(run, "score", [run.hand[0].id]);
            expect(run.powerOffers).toHaveLength(3);
            expect(new Set(run.powerOffers).size).toBe(3);
            expect(run.powerOffers).not.toContain("burrowbuck");
            expect(() => continuePainiataroRun(run)).toThrow("Choose a power card");
            expect(() => skipPainiataroShop(run)).toThrow("five power slots");
            expect(() => buyPainiataroPower(run, "burrowbuck", undefined)).toThrow("offered");
            const pot = painiataroPayout(run);
            const choice = run.powerOffers![0];
            const costPercent = PAINIATARO_POWER_CARDS[choice].rarity === "Common" ? 0.05 : 0.1;
            buyPainiataroPower(run, choice, undefined);
            expect(painiataroPayout(run)).toBe(pot - Math.ceil(pot * costPercent));
            expect(() => buyPainiataroPower(run, run.powerOffers![1], undefined)).toThrow("not open");
            continuePainiataroRun(run);
            expect(painiataroPayout(run)).toBe(
                Math.round(run.bet * run.prizeMultiplier) - Math.ceil(pot * costPercent));
        });

        test("full slots require replacement or allow skipping, without a refund", () => {
            const run = createPainiataroRun(100, 900);
            run.phase = "checkpoint";
            run.powers = [{ key: "burrowbuck" }, { key: "shellbit" }, { key: "acornip" }, { key: "daisydot" }, { key: "sootsqueak" }];
            preparePainiataroShop(run);
            expect(() => buyPainiataroPower(run, run.powerOffers![0], 5)).toThrow("slot to replace");
            const pot = painiataroPayout(run);
            const choice = run.powerOffers![0];
            const costPercent = PAINIATARO_POWER_CARDS[choice].rarity === "Common" ? 0.05 : 0.1;
            buyPainiataroPower(run, choice, 1);
            expect(run.powers[1].key).toBe(choice);
            expect(run.powers).toHaveLength(5);
            expect(painiataroPayout(run)).toBe(pot - Math.ceil(pot * costPercent));

            run.shopResolved = false;
            skipPainiataroShop(run);
            expect(run.shopResolved).toBe(true);
        });

        test.each([
            ["cloverhop", "♣"], ["spriggle", "♠"], ["fuzzlet", "♥"], ["pebblepup", "♦"],
        ] as const)("%s adds three persistent, uniquely identified cards", (key, suit) => {
            const run = createPainiataroRun(100, 900);
            run.phase = "checkpoint";
            run.powerOffers = [key];
            buyPainiataroPower(run, key, undefined);
            expect(run.extraCards).toHaveLength(3);
            expect(run.extraCards!.every(card => card.suit === suit)).toBe(true);
            continuePainiataroRun(run);
            const deck = [...run.hand, ...run.deck];
            expect(deck).toHaveLength(55);
            expect(run.deckCards).toHaveLength(55);
            expect(run.deckCards!.filter(card => card.id.startsWith("extra-"))).toHaveLength(3);
            expect(new Set(deck.map(card => card.id)).size).toBe(55);
            run.powers = [];
            run.phase = "round-cleared";
            continuePainiataroRun(run);
            if (run.phase === "boss-select") {
                choosePainiataroBoss(run, run.bossOffers![0].kind);
                run.boss = { kind: "short-hands", name: "The Hourglass", description: "" };
            }
            expect([...run.hand, ...run.deck]).toHaveLength(55);
        });

        test("Sootsqueak discards one card once per round without spending a normal discard", () => {
            const run = createPainiataroRun(100, 900);
            run.powers = [{ key: "sootsqueak" }];
            run.discardsUsed = 3;
            expect(() => activatePainiataroPower(run, "sootsqueak", [])).toThrow("exactly one");
            const id = run.hand[0].id;
            activatePainiataroPower(run, "sootsqueak", [id]);
            expect(run.hand.some(card => card.id === id)).toBe(false);
            expect(run.discardsUsed).toBe(3);
            expect(run.turnsUsed).toBe(0);
            expect(() => activatePainiataroPower(run, "sootsqueak", [run.hand[0].id])).toThrow("already been used");
            run.phase = "round-cleared";
            continuePainiataroRun(run);
            activatePainiataroPower(run, "sootsqueak", [run.hand[0].id]);
            expect(run.discardsUsed).toBe(0);
        });

        test("Rippletail discounts three quotas without compounding and vanishes after the third round", () => {
            const run = createPainiataroRun(100, 900);
            run.powers = [{ key: "rippletail" }];
            activatePainiataroPower(run, "rippletail", []);
            expect(run.quota).toBe(225);
            expect(painiataroNextQuota(run)).toBe(291);
            expect(() => activatePainiataroPower(run, "rippletail", [])).toThrow("already active");
            for (const [round, quota] of [[1, 225], [2, 291], [3, 420]]) {
                expect(run.round).toBe(round);
                expect(run.quota).toBe(quota);
                if (run.phase === "boss-select") {
                    choosePainiataroBoss(run, run.bossOffers![0].kind);
                    run.boss = { kind: "short-hands", name: "The Hourglass", description: "" };
                }
                run.roundScore = run.quota - 1;
                playPainiataroTurn(run, "score", [run.hand[0].id]);
                if (round < 3) continuePainiataroRun(run);
            }
            expect(run.powers).toEqual([]);
            expect(painiataroNextQuota(run)).toBe(378);
        });

        test("Rippletail immediately clears the round if its reduction meets the quota", () => {
            const run = createPainiataroRun(100, 900);
            run.powers = [{ key: "rippletail" }];
            run.roundScore = 225;
            activatePainiataroPower(run, "rippletail", []);
            expect(run.phase).toBe("round-cleared");
        });
    });

    test("discard does not consume a turn and losing ends after three scored hands", () => {
        const run = createPainiataroRun(20, 980);
        run.quota = 1_000_000_000;
        for (let turn = 0; turn < 3; turn++) {
            const discarded = run.hand[0].id;
            playPainiataroTurn(run, "discard", [discarded]);
            expect(run.turnsUsed).toBe(turn);
            playPainiataroTurn(run, "score", [run.hand[0].id]);
        }
        expect(run.phase).toBe("lost");
        expect(run.turnsUsed).toBe(3);
        expect(painiataroPayout(run)).toBe(21);
    });

    test("allows only three discards per round and resets the limit on advance", () => {
        const run = createPainiataroRun(20, 980);
        for (let discard = 0; discard < 3; discard++) {
            playPainiataroTurn(run, "discard", [run.hand[0].id]);
        }
        expect(run.discardsUsed).toBe(3);
        expect(() => playPainiataroTurn(run, "discard", [run.hand[0].id]))
            .toThrow("You can only discard 3 times per round");

        run.roundScore = run.quota;
        playPainiataroTurn(run, "score", [run.hand[0].id]);
        continuePainiataroRun(run);
        expect(run.discardsUsed).toBe(0);
    });
});
