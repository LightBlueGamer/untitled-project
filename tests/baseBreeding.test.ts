import { afterEach, expect, test, vi } from "vitest";

vi.mock("../src/core/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
import { breedTraits, breedingBonuses } from "../src/game/base/baseBreeding.js";

const male = { id: "1", key: "mossprout", gender: "M" as const, potential: { HP: 31, DMG: 31, DEF: 31, SPD: 31, CRIT: 31 } };
const female = { id: "2", key: "mossprout", gender: "F" as const, potential: { HP: 30, DMG: 30, DEF: 30, SPD: 30, CRIT: 30 } };
afterEach(() => vi.restoreAllMocks());

test("breeding skills stack with permanent bonuses and cap egg chance", () => {
    expect(breedingBonuses({})).toEqual({ eggChance: 0.5, hatchDuration: 1, potentialRolls: 0 });
    const bonuses = breedingBonuses({
        skills: ["egg_luck", "warm_nest", "selective_breeding"],
        prestigeBreedingChance: 0.05, prestigeHatchDurationMultiplier: 0.9,
    });

    expect(bonuses.eggChance).toBeCloseTo(0.6);
    expect(bonuses.hatchDuration).toBeCloseTo(0.81);
    expect(bonuses.potentialRolls).toBe(1);
    expect(breedingBonuses({ skills: ["egg_luck"], prestigeBreedingChance: 1 }).eggChance).toBe(1);
});

test("nurturing nest compounds per rank with existing hatch bonuses", () => {
    const bonuses = breedingBonuses({ skills: ["warm_nest", "nurturing_nest", "nurturing_nest"], prestigeHatchDurationMultiplier: 0.9 });
    expect(bonuses.hatchDuration).toBeCloseTo(0.9 * 0.9 * 0.99 ** 2);
});

test("inherits three distinct stats and rolls the others within five of either parent", () => {
    const random = vi.spyOn(Math, "random");
    const father = { ...male, potential: { HP: 10, DMG: 10, DEF: 10, SPD: 10, CRIT: 10 } };
    const mother = { ...female, potential: { HP: 20, DMG: 20, DEF: 20, SPD: 20, CRIT: 20 } };
    for (let offset = 0; offset < 11; offset++) {
        const rolls = [0.5, 0.5, 0, 0.1, 0, 0.9, 0, 0.1, 0.1, (offset + 0.5) / 11, 0.9, 0.999];
        random.mockImplementation(() => {
            const value = rolls.shift();
            if (value === undefined) throw new Error("Unexpected breeding roll");
            return value;
        });
        const child = breedTraits(father, mother);
        expect(child.potential).toEqual({ HP: 10, DMG: 20, DEF: 10, SPD: 5 + offset, CRIT: 25 });
    }
});

test("rolls evenly among valid values near the Potential limits", () => {
    const low = { ...male, potential: { HP: 1, DMG: 1, DEF: 1, SPD: 1, CRIT: 1 } };
    const high = { ...female, potential: { HP: 31, DMG: 31, DEF: 31, SPD: 31, CRIT: 31 } };
    const random = vi.spyOn(Math, "random");
    for (let index = 0; index < 6; index++) {
        const rolls = [0.5, 0.5, 0, 0.1, 0, 0.9, 0, 0.1, 0.1, (index + 0.5) / 6, 0.9, (index + 0.5) / 6];
        random.mockImplementation(() => {
            const value = rolls.shift();
            if (value === undefined) throw new Error("Unexpected breeding roll");
            return value;
        });
        expect(breedTraits(low, high).potential).toEqual({ HP: 1, DMG: 31, DEF: 1, SPD: 1 + index, CRIT: 26 + index });
    }
});

test("selective breeding keeps the higher of two parent-based rolls without changing inherited stats", () => {
    const father = { ...male, potential: { HP: 10, DMG: 10, DEF: 10, SPD: 10, CRIT: 10 } };
    const mother = { ...female, potential: { HP: 20, DMG: 20, DEF: 20, SPD: 20, CRIT: 20 } };
    const rolls = [0.5, 0.5, 0, 0.1, 0, 0.9, 0, 0.1, 0.1, 0, 0.9, 0.999, 0.9, 0.999, 0.1, 0];
    vi.spyOn(Math, "random").mockImplementation(() => {
        const value = rolls.shift();
        if (value === undefined) throw new Error("Unexpected breeding roll");
        return value;
    });
    expect(breedTraits(father, mother, 1).potential).toEqual({ HP: 10, DMG: 20, DEF: 10, SPD: 25, CRIT: 25 });
});

test("only parental variants appear, with half or double wild odds", () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
    random.mockReturnValueOnce(0.00049);
    expect(breedTraits({ ...male, key: "mossprout~silver" }, female).key).toBe("mossprout~silver");
    random.mockReturnValueOnce(0.00051);
    expect(breedTraits({ ...male, key: "mossprout~silver" }, female).key).toBe("mossprout");
    random.mockReturnValueOnce(0.00199);
    expect(breedTraits({ ...male, key: "mossprout~silver" }, { ...female, key: "mossprout~silver" }).key).toBe("mossprout~silver");
    random.mockReturnValueOnce(0.00201);
    expect(breedTraits({ ...male, key: "mossprout~silver" }, { ...female, key: "mossprout~silver" }).key).toBe("mossprout");
    random.mockReturnValueOnce(0.00055);
    expect(breedTraits({ ...male, key: "mossprout~silver" }, { ...female, key: "mossprout~gold" }).key).toBe("mossprout~gold");
    random.mockReturnValueOnce(0);
    expect(breedTraits(male, female).key).toBe("mossprout");
});
