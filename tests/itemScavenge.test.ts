import { describe, expect, test } from "vitest";
import Player from "../src/classes/Player.js";
import { calculateScavengeWeights, getScavengeCooldownMs, scavengeCooldownMs, scavengeExperience, scavengeOdds } from "../src/itemStorage.js";
import { items, tools } from "../src/resources/items.js";
import { Rarity } from "../src/resources/rarities.js";
import { formatRemaining } from "../src/bot/commands/scavenge.js";

describe("scavenging", () => {
    test("weights are reduced by circulation and improved by rarity skills and tools", () => {
        const player = new Player("Test", "1");
        const candidates = [
            { key: "wild_berries", item: items.wild_berries },
            { key: "fieldstone", item: items.fieldstone },
            { key: "sunstone", item: items.sunstone },
        ];
        const noTool = calculateScavengeWeights(candidates, new Map(), [], player, []);
        const crowded = calculateScavengeWeights(
            candidates, new Map([["wild_berries", 9_900]]), [], player, [],
        );
        expect(crowded[0]).toBeLessThan(noTool[0]);
        expect(crowded[1]).toBeGreaterThan(noTool[1]);
        expect(crowded[2]).toBeCloseTo(noTool[2]);

        const raritySkilled = new Player("Test", "2", { skills: ["scavenging_efficiency", "rare_finder"] });
        const skillWeights = calculateScavengeWeights(candidates, new Map(), [], raritySkilled, []);
        expect(skillWeights[0]).toBeCloseTo(noTool[0]);
        expect(skillWeights[2]).toBeCloseTo(noTool[2] * 1.2);
        expect(getScavengeCooldownMs(new Player("Test", "3"))).toBe(scavengeCooldownMs);
        expect(getScavengeCooldownMs(raritySkilled)).toBe(Math.floor(scavengeCooldownMs * 0.85));

        const withPick = calculateScavengeWeights(
            [{ key: "iron_ore", item: items.iron_ore }, { key: "moonleaf", item: items.moonleaf }],
            new Map(),
            [tools.iron_pick],
            player,
            [],
        );
        const withoutPick = calculateScavengeWeights(
            [{ key: "iron_ore", item: items.iron_ore }, { key: "moonleaf", item: items.moonleaf }], new Map(), [], player, [],
        );
        expect(withPick[0]).toBeGreaterThan(withoutPick[0]);
    });

    test("circulation changes normalized odds and preserves a minimum item weight", () => {
        const player = new Player("Test", "1");
        const candidates = [
            { key: "wild_berries", item: items.wild_berries },
            { key: "fieldstone", item: items.fieldstone },
            { key: "sunstone", item: items.sunstone },
        ];
        const base = calculateScavengeWeights(candidates, new Map(), [], player, []);
        const nine = calculateScavengeWeights(candidates, new Map([["wild_berries", 9]]), [], player, []);
        const scarce = calculateScavengeWeights(candidates, new Map([["wild_berries", 100]]), [], player, []);
        const abundant = calculateScavengeWeights(candidates, new Map([["wild_berries", 9_900]]), [], player, []);
        const capped = calculateScavengeWeights(candidates, new Map([["wild_berries", 100_000]]), [], player, []);
        expect(nine[0] / nine[1]).toBeCloseTo(base[0] / base[1] / Math.sqrt(1.9));
        expect(scarce[0] / scarce[1]).toBeCloseTo(base[0] / base[1] / Math.sqrt(11));
        expect(abundant[0] / abundant[1]).toBeCloseTo(base[0] / base[1] * 0.1);
        expect(capped[0]).toBeCloseTo(abundant[0]);
        expect(1 / scavengeOdds(scarce)[0]!).toBeLessThan(1 / scavengeOdds(base)[0]!);
        expect(1 / scavengeOdds(abundant)[0]!).toBeLessThan(1 / scavengeOdds(scarce)[0]!);
        expect(scarce[2]).toBeCloseTo(base[2]);
    });

    test("rarity roll has the requested baseline distribution and respects tool restrictions", () => {
        const candidates = Object.entries(items).filter(([, item]) => item.canScavenge)
            .map(([key, item]) => ({ key, item }));
        const player = new Player("Test", "1");
        const base = calculateScavengeWeights(candidates, new Map(), [], player, []);
        const groups = Object.values(Rarity).map(rarity => candidates.reduce((sum, candidate, index) =>
            sum + (candidate.item.rarity === rarity ? base[index] : 0), 0));
        [65.47, 22, 7, 3, 1.5, 0.8, 0.23]
            .forEach((expected, index) => expect(groups[index]).toBeCloseTo(expected, 10));
        const total = base.reduce((sum, weight) => sum + weight, 0);
        const eternal = candidates.filter(candidate => candidate.item.rarity === Rarity.Eternal);
        expect(total / groups[6]).toBeCloseTo(100 / 0.23, 6);
        for (const rarity of Object.values(Rarity)) {
            const indices = candidates.flatMap((candidate, index) => candidate.item.rarity === rarity ? [index] : []);
            for (const index of indices) expect(base[index]).toBeCloseTo(base[indices[0]], 10);
        }
        const eternalIndex = candidates.findIndex(candidate => candidate.item.rarity === Rarity.Eternal);
        expect(total / base[eternalIndex]).toBeCloseTo(100 * eternal.length / 0.23, 6);
        const sieve = calculateScavengeWeights(candidates, new Map(), [tools.moonlit_sieve], player, []);
        expect(sieve[candidates.findIndex(candidate => candidate.key === "wild_berries")]).toBe(0);
        const common = candidates.findIndex(candidate => candidate.key === "fieldstone");
        const rare = candidates.findIndex(candidate => candidate.key === "basalt_core");
        const rarityTotal = (weights: number[], rarity: Rarity) => candidates.reduce((sum, candidate, index) =>
            sum + (candidate.item.rarity === rarity ? weights[index] : 0), 0);
        expect(rarityTotal(sieve, candidates[rare].item.rarity) / rarityTotal(sieve, candidates[common].item.rarity))
            .toBeCloseTo(7 * 1.6 / 65.47);
        const blocked = calculateScavengeWeights([{ key: "wild_berries", item: items.wild_berries }], new Map(), [tools.iron_pick], player, []);
        expect(blocked).toEqual([0]);
        expect(() => scavengeOdds(blocked)).toThrow();
        const partlyBlocked = calculateScavengeWeights([
            { key: "wild_berries", item: items.wild_berries },
            { key: "iron_ore", item: items.iron_ore },
        ], new Map(), [tools.iron_pick], player, []);
        expect(scavengeOdds(partlyBlocked)).toEqual([null, 1]);
    });

    test("tool mastery adds a tool slot and cooldown responses show remaining time", () => {
        expect(new Player("Test", "1").toolSlots).toBe(1);
        expect(new Player("Test", "2", { skills: ["scavenging_efficiency", "rare_finder", "extra_find", "tool_mastery"] }).toolSlots)
            .toBe(2);
        expect(scavengeCooldownMs).toBe(5 * 60 * 1000);
        expect(formatRemaining(121_001)).toBe("2 minutes and 2 seconds");
        expect(formatRemaining(1_200)).toBe("2 seconds");
    });

    test("consumables grant timed scavenging effects", () => {
        expect(items.trail_rations.consumableBonus).toMatchObject({
            type: "extraFindChance",
            multiplier: 0.05,
            durationMinutes: 25,
        });
        expect(items.moonleaf.consumableBonus?.type).toBe("scavengeRarity");
    });

    test("odds use normalized actual weights and scavenging XP scales with rarity, price and quantity", () => {
        expect(scavengeOdds([1, 3, 0])).toEqual([4, 4 / 3, null]);
        expect(() => scavengeOdds([0, 0])).toThrow();
        const common = items.wild_berries;
        const rare = items.sunstone;
        expect(scavengeExperience(rare, 1)).toBeGreaterThan(scavengeExperience(common, 1));
        expect(scavengeExperience({ ...common, price: common.price * 100 }, 1))
            .toBeGreaterThan(scavengeExperience(common, 1));
        expect(scavengeExperience(common, 2)).toBe(scavengeExperience(common, 1) * 2);
        const base = new Player("Test", "1").addScavengeExperience(100);
        const skilled = new Player("Test", "2", { skills: ["scavenging_experience"] }).addScavengeExperience(100);
        expect(base.experienceAwarded).toBe(100);
        expect(skilled.experienceAwarded).toBe(125);
        expect(skilled.progression.didLevelUp).toBe(true);
        const both = new Player("Test", "3", { skills: ["scavenging_experience", "scavenging_experience_2"] })
            .addScavengeExperience(100);
        expect(both.experienceAwarded).toBe(168);
    });

    test("stacks general XP bonuses from skills, prestige, companions, and votes", () => {
        const player = new Player("Test", "4", {
            skills: ["experience_gain_1", "experience_multiplier_1"],
            prestigeExperienceFlat: 10,
            experienceMultiplier: 1.1,
            equippedCompanion: "solmane",
        });
        expect(player.addScavengeExperience(100, 1.5).experienceAwarded).toBe(284);
    });
});
