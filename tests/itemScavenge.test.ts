import { describe, expect, test } from "vitest";
import Player from "../src/classes/Player.js";
import { calculateScavengeWeights, getScavengeCooldownMs, scavengeCooldownMs, scavengeExperience, scavengeOdds } from "../src/game/items/itemStorage.js";
import { items, tools } from "../src/resources/items.js";
import { Rarity } from "../src/resources/rarities.js";
import { formatRemaining } from "../src/bot/commands/scavenge.js";
import { itemPrices } from "../src/game/items/itemPricing.js";

describe("circulation-based item prices", () => {
    test("uses same-rarity supply, with zero and one copy priced equally", () => {
        const price = (own: number, others: number) => itemPrices(new Map([
            ["iron_ore", String(own)], ["moonleaf", String(others)],
        ])).get("iron_ore");
        expect(price(0, 10)).toBe(price(1, 10));
        expect(price(1, 10)).toBe(20);
        expect(price(10, 1)).toBe(16);
        expect(price(1000000000, 1)).toBe(1);
        expect(itemPrices(new Map()).get("small_pouch")).toBe(0);
    });

    test("other rarities increase prices less than same-rarity scarcity and affect scavenging XP", () => {
        const baseline = itemPrices(new Map([["iron_ore", "10"], ["moonleaf", "1"]])).get("iron_ore")!;
        const otherRarity = itemPrices(new Map([["iron_ore", "10"], ["moonleaf", "1"], ["wild_berries", "10000"]])).get("iron_ore")!;
        const scarce = itemPrices(new Map([["iron_ore", "1"], ["moonleaf", "10"]])).get("iron_ore")!;
        expect(otherRarity).toBeGreaterThan(baseline);
        expect(otherRarity).toBeLessThan(scarce);
        expect(scavengeExperience(items.iron_ore, 1, scarce)).toBeGreaterThan(scavengeExperience(items.iron_ore, 1, baseline));
    });
});

describe("scavenging", () => {
    test("uses the larger of recent drops and current circulation without changing rarity totals", () => {
        const candidates = [
            { key: "wild_berries", item: items.wild_berries },
            { key: "fieldstone", item: items.fieldstone },
        ];
        const player = new Player("Test", "1");
        const weights = (circulation: number, score: number) => calculateScavengeWeights(
            candidates, new Map([["wild_berries", circulation]]), [], player, [], new Map([["wild_berries", score]]),
        );
        const base = weights(0, 0);
        const recent = weights(10, 100);
        expect(recent[0] / recent[1]).toBeCloseTo(base[0] / base[1] / Math.sqrt(11));
        expect(recent).toEqual(weights(100, 10));
        expect(recent).toEqual(weights(100, 0));
        expect(recent[0] + recent[1]).toBeCloseTo(base[0] + base[1]);
        expect(weights(0, 100_000)).toEqual(weights(9_900, 0));
    });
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

    test("quick scavenger compounds after existing cooldown bonuses and the old minimum", () => {
        const player = new Player("Test", "1", { skills: ["scavenging_efficiency", "quick_scavenger", "quick_scavenger"] });
        expect(getScavengeCooldownMs(player)).toBe(Math.floor(scavengeCooldownMs * 0.85 * 0.995 ** 2));
        const many = new Player("Test", "2", { skills: Array(2000).fill("quick_scavenger") });
        expect(getScavengeCooldownMs(many)).toBe(Math.max(1, Math.floor(scavengeCooldownMs * 0.995 ** 2000)));
        class ShortBaseCooldown extends Player {
            override get scavengeCooldownMultiplier() { return 0.1 * 0.995 ** 2; }
        }
        const shortBase = new ShortBaseCooldown("Test", "4", { skills: ["quick_scavenger", "quick_scavenger"] });
        expect(getScavengeCooldownMs(shortBase)).toBe(Math.floor(60_000 * 0.995 ** 2));
        const extreme = new Player("Test", "3", { skills: Array(200000).fill("quick_scavenger") });
        expect(getScavengeCooldownMs(extreme)).toBe(1);
    });

    test("consumables grant timed scavenging effects", () => {
        expect(items.trail_rations.consumableBonus).toMatchObject({
            type: "extraFindChance",
            multiplier: 0.05,
            durationMinutes: 25,
        });
        expect(items.moonleaf.consumableBonus?.type).toBe("scavengeRarity");
    });

    test("XP consumables reject rewards beyond supported precision", () => {
        const player = new Player("Test", "1", { experience: 1, totalExperience: 1 });
        expect(() => player.addConsumableExperience(Number.MAX_SAFE_INTEGER)).toThrow("supported precision");
        expect(() => player.addConsumableExperience(Infinity)).toThrow("Invalid consumable XP reward");
        expect(player.experience).toBe(1);
    });

    test("scavenging XP uses the rarity bonus per item while preserving the price contribution", () => {
        const bonuses = [
            [Rarity.Common, 0], [Rarity.Uncommon, 15], [Rarity.Rare, 40],
            [Rarity.Epic, 100], [Rarity.Legendary, 250], [Rarity.Mythic, 600], [Rarity.Eternal, 1500],
        ] as const;
        for (const [rarity, bonus] of bonuses) {
            const item = { ...items.wild_berries, rarity };
            expect(scavengeExperience(item, 1, 100)).toBe(15 + bonus + 30);
            expect(scavengeExperience(item, 2, 100)).toBe(2 * (15 + bonus + 30));
        }
        expect(scavengeExperience({ ...items.wild_berries, rarity: Rarity.Eternal }, 1, 1_000_000))
            .toBe(15 + 1500 + 1000);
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
