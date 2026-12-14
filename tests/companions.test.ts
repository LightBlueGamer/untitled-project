import { describe, expect, test } from "vitest";
import {
    applyCompanionBonus,
    companionMaleChance,
    companionPotentialStats,
    companionSelectionWeights,
    companions,
    getCompanion,
    rollCompanionTraits,
} from "../src/resources/companions.js";
import { Rarity, rarityWeights } from "../src/resources/rarities.js";
import { createAdditionalCompanions } from "../src/resources/additionalCompanions.js";

describe("companion catalog", () => {
    test("Potential adjusts stats independently after variant scaling and rejects invalid values", () => {
        const stats = { HP: 100, DMG: 25, DEF: 30, SPD: 40, CRIT: 5 };
        const minimum = { HP: 1, DMG: 1, DEF: 1, SPD: 1, CRIT: 1 };
        expect(companionPotentialStats(stats, minimum)).toEqual(stats);
        const potential = { HP: 31, DMG: 11, DEF: 21, SPD: 6, CRIT: 31 };
        expect(companionPotentialStats(stats, potential)).toEqual({ HP: 130, DMG: 28, DEF: 36, SPD: 42, CRIT: 7 });
        const gold = getCompanion("mossprout~gold")!.stats;
        expect(companionPotentialStats(gold, { ...minimum, HP: 31 }).HP).toBe(73);
        for (const invalid of [0, 32, 2.5, NaN, Infinity]) {
            expect(() => companionPotentialStats(stats, { ...minimum, DEF: invalid })).toThrow("Invalid DEF Potential");
        }
    });

    test("rolls independent traits across the potential range", () => {
        const rolls = [0, 0, 0.3, 0.5, 0.89, 0.999999];
        const traits = rollCompanionTraits("mossprout", () => {
            const value = rolls.shift();
            if (value === undefined) throw new Error("Unexpected roll");
            return value;
        });
        expect(traits).toEqual({ gender: "M", potential: { HP: 1, DMG: 2, DEF: 3, SPD: 8, CRIT: 31 } });
        expect(rollCompanionTraits("mossprout", () => 0.5).gender).toBe("F");
        for (const invalid of [-1, 1, NaN, Infinity]) {
            expect(() => rollCompanionTraits("mossprout", () => invalid)).toThrow("Invalid companion trait roll");
        }
    });

    test("uses each species' gender odds, including variants and rare genders", () => {
        for (const [key, chance] of [
            ["mossprout", 0.5], ["bramblebee", 0.1], ["runesphinx", 0.25],
            ["prismoth", 0.75], ["coinling", 0.9], ["dawnphoenix", 0.01], ["originwyrm", 0.99],
        ] as const) {
            expect(companionMaleChance(key)).toBe(chance);
            expect(companionMaleChance(`${key}~gold`)).toBe(chance);
            expect(rollCompanionTraits(key, () => chance - 0.001).gender).toBe("M");
            expect(rollCompanionTraits(key, () => chance).gender).toBe("F");
        }
        expect(() => rollCompanionTraits("missing")).toThrow("Unknown companion");
    });

    test("potential values above 10 are rare while all values remain possible", () => {
        const counts = Array<number>(32).fill(0);
        const samples = 100_000;
        for (let i = 0; i < samples; i++) {
            let calls = 0;
            const traits = rollCompanionTraits("mossprout", () => calls++ === 0 ? 0 : (i + 0.5) / samples);
            counts[traits.potential.HP]++;
        }
        const above10 = counts.slice(11).reduce((sum, count) => sum + count, 0) / samples;
        expect(above10).toBeGreaterThan(0.05);
        expect(above10).toBeLessThan(0.06);
        for (let value = 1; value <= 31; value++) {
            expect(counts[value]).toBeGreaterThan(0);
            if (value > 1) expect(counts[value]).toBeLessThanOrEqual(counts[value - 1]);
        }
    });

    test("provides unique creatures with valid stats, bonuses, rarities and weights", () => {
        const values = Object.values(companions);
        expect(values.length).toBe(164);
        expect(new Set(values.map(companion => companion.name)).size).toBe(values.length);
        expect(new Set(values.map(companion => companion.rarity))).toEqual(new Set(Object.values(Rarity)));
        for (const [key, companion] of Object.entries(companions)) {
            expect(getCompanion(key)).toBe(companion);
            expect(companion.description.length).toBeGreaterThan(0);
            expect(companion.lore.length).toBeGreaterThan(0);
            expect(companion.abilityDescription.length).toBeGreaterThan(0);
            expect(companion.description).toBe(`${companion.lore} ${companion.abilityDescription}`);
            expect(Number.isFinite(companion.chanceWeight)).toBe(true);
            expect(companion.chanceWeight).toBeGreaterThan(0);
            for (const stat of Object.values(companion.stats)) {
                expect(Number.isFinite(stat)).toBe(true);
                expect(stat).toBeGreaterThan(0);
            }
            const bonus = companion.bonus;
            if ("multiplier" in bonus) expect(bonus.multiplier).toBeGreaterThan(1);
            else expect(bonus.amount).toBeGreaterThan(0);
        }
        expect(getCompanion("missing")).toBeUndefined();
        expect(getCompanion("toString")).toBeUndefined();
    });

    test("adds twenty-one distinct companions of each rarity with varied useful bonuses", () => {
        const added = createAdditionalCompanions();
        expect(Object.keys(added)).toHaveLength(147);
        expect(new Set(Object.values(added).map(companion => companion.name)).size).toBe(147);
        for (const rarity of Object.values(Rarity)) {
            const group = Object.entries(added).filter(([, companion]) => companion.rarity === rarity);
            expect(group).toHaveLength(21);
            expect(new Set(group.map(([, companion]) => companion.bonus.type)).size).toBeGreaterThanOrEqual(5);
            expect(new Set(group.map(([, companion]) => companion.chanceWeight)).size).toBe(21);
            for (const [key, companion] of group) {
                expect(companions[key]).toEqual(companion);
                expect(companion.description.length).toBeGreaterThan(30);
                expect(companion.chanceWeight).toBeGreaterThanOrEqual(1);
                expect(Object.values(companion.stats).every(value => value > 0)).toBe(true);
            }
        }
    });

    test("applies reward bonuses only to their specified reward", () => {
        expect(applyCompanionBonus(100, "experience", companions.mossprout)).toBe(105);
        expect(applyCompanionBonus(100, "balance", companions.mossprout)).toBe(100);
        expect(applyCompanionBonus(100, "balance", companions.coinling)).toBe(105);
        expect(applyCompanionBonus(100, "experience", companions.sparkit)).toBe(104);
        expect(applyCompanionBonus(100, "balance", companions.burrowbuck)).toBe(112);
        expect(applyCompanionBonus(1, "skillPoints", companions.runowl)).toBe(2);
        expect(applyCompanionBonus(100, "experience", companions.runowl)).toBe(100);
        expect(applyCompanionBonus(100, "experience", companions.glimmerfox)).toBe(100);
        expect(applyCompanionBonus(100, "experience")).toBe(100);
        expect(applyCompanionBonus(100, "experience", companions.solmane)).toBeCloseTo(115);
        expect(applyCompanionBonus(100, "balance", companions.auroragon)).toBe(125);
    });

    test("baseline rarity probabilities and individual weights are independent", () => {
        const weights = companionSelectionWeights([]);
        expect(Object.values(rarityWeights)).toEqual([65.47, 22, 7, 3, 1.5, 0.8, 0.23]);
        for (const rarity of Object.values(Rarity)) {
            const group = weights.filter(({ key }) => companions[key].rarity === rarity);
            expect(group.reduce((sum, entry) => sum + entry.weight, 0)).toBeCloseTo(rarityWeights[rarity], 10);
            const first = group[0];
            for (const entry of group) {
                expect(entry.weight / first.weight).toBeCloseTo(
                    companions[entry.key].chanceWeight / companions[first.key].chanceWeight, 10);
            }
        }
        const moss = weights.find(entry => entry.key === "mossprout")!.weight;
        const coin = weights.find(entry => entry.key === "coinling")!.weight;
        expect(moss / coin).toBeCloseTo(companions.mossprout.chanceWeight / companions.coinling.chanceWeight);
        const total = weights.reduce((sum, entry) => sum + entry.weight, 0);
        const eternal = weights.filter(({ key }) => companions[key].rarity === Rarity.Eternal)
            .reduce((sum, entry) => sum + entry.weight, 0);
        expect(total / eternal).toBeCloseTo(100 / 0.23, 6);
        const eternalWeight = weights.filter(({ key }) => companions[key].rarity === Rarity.Eternal);
        for (const entry of eternalWeight) {
            expect(entry.weight / eternalWeight[0].weight).toBeCloseTo(
                companions[entry.key].chanceWeight / companions[eternalWeight[0].key].chanceWeight, 6);
        }
    });

    test("rarity skills stack with equipped bonuses and circulation for every rarity", () => {
        const circulation = Object.keys(companions).map(key => ({ key, quantity: "100" }));
        const baseline = companionSelectionWeights(circulation);
        const boosted = companionSelectionWeights(circulation, companions.glimmerfox, 1.25 * 1.2);
        for (let i = 0; i < baseline.length; i++) {
            const candidate = companions[baseline[i].key];
            const rare = ![Rarity.Common, Rarity.Uncommon].includes(candidate.rarity);
            expect(boosted[i].weight).toBeCloseTo(baseline[i].weight * (rare ? 1.25 * 1.25 * 1.2 : 1));
        }
    });

    test("more circulating companions reduce their normalized encounter probability", () => {
        const base = companionSelectionWeights([]);
        const nine = companionSelectionWeights([{ key: "mossprout", quantity: "9" }]);
        const some = companionSelectionWeights([{ key: "mossprout", quantity: "100" }]);
        const more = companionSelectionWeights([{ key: "mossprout", quantity: "300" }]);
        const probability = (weights: typeof base, key: string) =>
            weights.find(entry => entry.key === key)!.weight / weights.reduce((sum, entry) => sum + entry.weight, 0);
        expect(probability(some, "mossprout")).toBeLessThan(probability(base, "mossprout"));
        expect(probability(nine, "mossprout") / probability(nine, "coinling"))
            .toBeCloseTo((companions.mossprout.chanceWeight / 1.36) / companions.coinling.chanceWeight, 10);
        expect(probability(nine, "mossprout")).toBeLessThan(probability(base, "mossprout"));
        expect(probability(more, "mossprout")).toBeLessThan(probability(some, "mossprout"));
        expect(some.find(entry => entry.key === "coinling")!.weight)
            .toBeGreaterThan(base.find(entry => entry.key === "coinling")!.weight);
        expect(some.filter(entry => companions[entry.key].rarity === Rarity.Common)
            .reduce((sum, entry) => sum + entry.weight, 0)).toBeCloseTo(65.47);
    });

    test("multiple equipped rarity bonuses multiply only rare-or-higher weights", () => {
        const baseline = companionSelectionWeights([]);
        const boosted = companionSelectionWeights([], [companions.glimmerfox, companions.prismoth]);
        for (let i = 0; i < baseline.length; i++) {
            const rarity = companions[baseline[i].key].rarity;
            const multiplier = [Rarity.Common, Rarity.Uncommon].includes(rarity) ? 1 : 1.25 * 1.5;
            expect(boosted[i].weight).toBeCloseTo(baseline[i].weight * multiplier);
        }
    });
});
