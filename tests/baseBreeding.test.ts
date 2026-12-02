import { afterEach, expect, test, vi } from "vitest";

vi.mock("../src/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
import { breedTraits } from "../src/baseBreeding.js";

const male = { id: "1", key: "mossprout", gender: "M" as const, potential: { HP: 31, DMG: 31, DEF: 31, SPD: 31, CRIT: 31 } };
const female = { id: "2", key: "mossprout", gender: "F" as const, potential: { HP: 30, DMG: 30, DEF: 30, SPD: 30, CRIT: 30 } };
afterEach(() => vi.restoreAllMocks());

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
