import { afterEach, expect, test, vi } from "vitest";

vi.mock("../src/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
import { breedTraits, breedingBonuses } from "../src/baseBreeding.js";

const male = { id: "1", key: "mossprout", gender: "M" as const, potential: { HP: 31, DMG: 31, DEF: 31, SPD: 31, CRIT: 31 } };
const female = { id: "2", key: "mossprout", gender: "F" as const, potential: { HP: 30, DMG: 30, DEF: 30, SPD: 30, CRIT: 30 } };
afterEach(() => vi.restoreAllMocks());

test("breeding skills stack with permanent bonuses and cap egg chance", () => {
    expect(breedingBonuses({})).toEqual({ eggChance: 0.25, hatchDuration: 1, potentialRolls: 0 });
    const bonuses = breedingBonuses({
        skills: ["egg_luck", "warm_nest", "selective_breeding"],
        prestigeBreedingChance: 0.05, prestigeHatchDurationMultiplier: 0.9,
    });
    expect(bonuses.eggChance).toBeCloseTo(0.35);
    expect(bonuses.hatchDuration).toBeCloseTo(0.81);
    expect(bonuses.potentialRolls).toBe(1);
    expect(breedingBonuses({ skills: ["egg_luck"], prestigeBreedingChance: 1 }).eggChance).toBe(1);
});

test("selective breeding improves only non-inherited Potential and keeps the higher roll", () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
    const normal = breedTraits(male, female);
    const normalCalls = random.mock.calls.length;
    let calls = 0;
    random.mockImplementation(() => calls++ >= normalCalls ? 0.99 : 0.5);
    const improved = breedTraits(male, female, 1);
    for (const stat of ["HP", "DMG", "DEF", "SPD", "CRIT"] as const) {
        if (normal.potential[stat] === 30) expect(improved.potential[stat]).toBe(30);
        else expect(improved.potential[stat]).toBeGreaterThan(normal.potential[stat]);
    }
    calls = 0;
    random.mockImplementation(() => calls++ >= normalCalls ? 0 : 0.5);
    expect(breedTraits(male, female, 1)).toEqual(normal);
});

test("inherits three distinct parental potential stats and rolls the others normally", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const child = breedTraits(male, female);
    expect(child.key).toBe("mossprout");
    expect(Object.values(child.potential).filter(value => value === 30 || value === 31)).toHaveLength(3);
    expect(Object.values(child.potential).every(value => value >= 1 && value <= 31)).toBe(true);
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
