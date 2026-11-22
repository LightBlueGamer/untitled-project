import { describe, expect, test } from "vitest";
import Player from "../src/classes/Player.js";
import { applyCompanionBonus, companionSelectionWeights, companions, companionVariants, getCompanion, rollCompanionVariant } from "../src/resources/companions.js";
import { rollLootboxReward } from "../src/resources/lootboxes.js";
import { Rarity } from "../src/resources/rarities.js";

describe("companion variants", () => {
    test("rolls the exact requested independent categorical odds without adding catalog entries", () => {
        const counts = new Map<string, number>();
        for (let i = 0; i < 50_000; i++) {
            const key = rollCompanionVariant("mossprout", () => (i + 0.5) / 50_000);
            counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        expect(Object.fromEntries(counts)).toEqual({
            "mossprout~rainbow": 1, "mossprout~shimmering": 2, "mossprout~gold": 10,
            "mossprout~silver": 50, mossprout: 49_937,
        });
        expect(Object.keys(companions).some(key => key.includes("~"))).toBe(false);
        expect(getCompanion("mossprout~invalid")).toBeUndefined();
        expect(getCompanion("__proto__~silver")).toBeUndefined();
        expect(getCompanion("mossprout~gold~silver")).toBeUndefined();
    });

    test.each([
        ["silver", 1.1], ["gold", 1.25], ["shimmering", 1.5], ["rainbow", 2],
    ])("%s scales stats, flat bonuses, and the extra part of multipliers by %s", (variant, multiplier) => {
        const xp = getCompanion(`mossprout~${variant}`)!;
        const flat = getCompanion(`sparkit~${variant}`)!;
        expect(xp.stats.HP).toBe(Math.round(companions.mossprout.stats.HP * multiplier));
        expect(xp.stats.CRIT).toBe(Math.round(companions.mossprout.stats.CRIT * multiplier));
        expect(applyCompanionBonus(100, "experience", xp)).toBeCloseTo(100 * (1 + 0.05 * multiplier));
        expect(applyCompanionBonus(100, "experience", flat)).toBeCloseTo(100 + 4 * multiplier);
        expect(xp.description).toContain(`${5 * multiplier}% more XP`);
    });

    test("rounds every variant stat to the nearest whole number", () => {
        expect(getCompanion("mossprout~silver")!.stats.HP).toBe(50);
        expect(getCompanion("mossprout~gold")!.stats.HP).toBe(56);
        expect(getCompanion("mossprout~shimmering")!.stats.CRIT).toBe(5);
        for (const [key, base] of Object.entries(companions)) {
            for (const [variant, { multiplier }] of Object.entries(companionVariants)) {
                const stats = getCompanion(`${key}~${variant}`)!.stats;
                for (const stat of ["HP", "DMG", "DEF", "SPD", "CRIT"] as const) {
                    expect(stats[stat]).toBe(Math.round(base.stats[stat] * multiplier));
                    expect(Number.isInteger(stats[stat])).toBe(true);
                }
            }
        }
    });

    test("rarity and casino bonuses use the scaled effect when equipped", () => {
        const baseline = companionSelectionWeights([]);
        const variant = getCompanion("glimmerfox~rainbow")!;
        const boosted = companionSelectionWeights([], [variant]);
        const rare = baseline.findIndex(entry => entry.key === "prismoth");
        expect(boosted[rare].weight).toBeCloseTo(baseline[rare].weight * 1.5);
        const casino = Object.entries(companions).find(([, companion]) => companion.bonus.type === "casinoPayoutMultiplier")!;
        const boostedCasino = getCompanion(`${casino[0]}~gold`)!;
        if (casino[1].bonus.type !== "casinoPayoutMultiplier" || boostedCasino.bonus.type !== "casinoPayoutMultiplier") throw new Error("Missing casino bonus");
        expect(boostedCasino.bonus.multiplier).toBeCloseTo(1 + (casino[1].bonus.multiplier - 1) * 1.25);
    });

    test("fractional variant skill points accumulate over level-ups and reloads", () => {
        let player = new Player("Test", "1", { equippedCompanions: ["runowl~silver"] });
        const gains: number[] = [];
        for (let i = 0; i < 10; i++) {
            gains.push(player.addExperience(player.xpForNextLevel(player.level) - player.experience).skillPointsGained);
            if (i === 4) player = new Player("Test", "1", player.toJSON());
        }
        expect(gains).toEqual([2, 2, 2, 2, 2, 2, 2, 2, 2, 3]);
        expect(player.skillPoints).toBe(21);
        expect(player.toJSON().variantSkillPointHundredths).toBe(0);
    });

    test("fractional bonuses from multiple variants combine across multi-level gains", () => {
        const player = new Player("Test", "1", {
            equippedCompanions: ["runowl~silver", "chronowing~gold"], prestigeCompanionSlot: true,
        });
        const xp = [1, 2, 3].reduce((sum, level) => sum + player.xpForNextLevel(level), 0);
        const result = player.addExperience(xp);
        expect(result.levelsGained).toBe(3);
        expect(result.skillPointsGained).toBe(10);
        expect(player.toJSON().variantSkillPointHundredths).toBe(5);
    });

    test("lootbox companion rewards roll and retain their variant", () => {
        const rolls = [0.5, 0, 0, 0];
        const reward = rollLootboxReward(Rarity.Common, 1, 1, () => {
            const value = rolls.shift();
            if (value === undefined) throw new Error("Unexpected random roll");
            return value;
        });
        expect(reward).toEqual({ type: "companion", key: "mossprout~rainbow" });
    });
});
