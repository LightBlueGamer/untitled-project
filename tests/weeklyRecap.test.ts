import { describe, expect, test } from "vitest";
import { companionWorth } from "../src/game/companions/companionWorth.js";
import { weeklyRecapMessage, type WeekSummary } from "../src/game/players/weeklyRecap.js";
import { companions } from "../src/resources/companions.js";
import { Rarity } from "../src/resources/rarities.js";

const quiet: WeekSummary = {
    experience: 0, moneyBefore: 100, moneyAfter: 100, worthBefore: 100, worthAfter: 140,
    duelsWon: 0, duelsLost: 0, duelsDrawn: 0, casinoBets: 0, casinoNet: 0, finds: [],
};

describe("weekly recap", () => {
    test("stays silent for a week without activity", () => {
        expect(weeklyRecapMessage(quiet)).toBeNull();
        expect(weeklyRecapMessage({ ...quiet, finds: [{ kind: "item", key: "not_an_item" }] })).toBeNull();
    });

    test("lists results and the rarest addition", () => {
        expect(weeklyRecapMessage({
            experience: 12_345, moneyBefore: 5_000, moneyAfter: 3_800, worthBefore: 10_000, worthAfter: 12_500,
            duelsWon: 3, duelsLost: 1, duelsDrawn: 0, casinoBets: 4, casinoNet: -250,
            finds: [{ kind: "item", key: "potato" }, { kind: "companion", key: "mossprout" }, { kind: "item", key: "antique_hourglass" }],
        })).toBe("XP gained: 12,345. Money: −$1,200 (now $3,800). Net worth: +$2,500 (now $12,500). "
            + "Best new addition: Antique Hourglass (Epic). Duels: 3 won, 1 lost. Casino: −$250.");
    });

    test("leaves out what did not happen", () => {
        expect(weeklyRecapMessage({ ...quiet, experience: 5 }))
            .toBe("XP gained: 5. Money: no change (now $100). Net worth: +$40 (now $140).");
    });
});

describe("companion worth", () => {
    const keyOf = (rarity: Rarity) => Object.entries(companions).find(([, companion]) => companion.rarity === rarity)![0];

    test("rises with rarity, Potential and variant", () => {
        const values = Object.values(Rarity).map(rarity => companionWorth(keyOf(rarity), 20));
        expect(values).toEqual([...values].sort((left, right) => left - right));
        expect(companionWorth("mossprout", 5)).toBe(25);
        expect(companionWorth("mossprout", 155)).toBe(125);
        expect(companionWorth("mossprout~gold", 5)).toBe(250);
        expect(companionWorth("unknown", 155)).toBe(0);
    });

    test("values a group like its copies", () => {
        expect(companionWorth("mossprout", 160, 2)).toBe(companionWorth("mossprout", 5) + companionWorth("mossprout", 155));
    });
});
