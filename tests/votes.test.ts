import { afterEach, describe, expect, test, vi } from "vitest";

const db = vi.hoisted(() => ({ connect: vi.fn(), query: vi.fn() }));
vi.mock("../src/core/database.js", () => ({ getPool: () => db }));

import Player from "../src/classes/Player.js";
import { lootboxRewardRarityWeights } from "../src/resources/lootboxes.js";
import { Rarity } from "../src/resources/rarities.js";
import { voteBoost, voteCrateRarityBonus, voteStreakRewards } from "../src/resources/votes.js";
import { recordVote } from "../src/game/players/voteStorage.js";

afterEach(() => vi.clearAllMocks());

describe("vote progression", () => {
    test("streak increases both strength and cumulative duration, including milestone bonuses", () => {
        expect(voteBoost(1, false)).toEqual({ multiplier: 1.01, durationMinutes: 60 });
        expect(voteBoost(5, false)).toEqual({ multiplier: 1.05, durationMinutes: 65 });
        expect(voteBoost(10, true)).toEqual({ multiplier: 1.12, durationMinutes: 200 });
        expect(voteBoost(15, false)).toEqual({ multiplier: 1.15, durationMinutes: 85 });
    });

    test("profile streak ticks describe the non-milestone reward for each streak length", () => {
        const rewards = voteStreakRewards();
        expect(rewards).toHaveLength(100);
        expect(rewards[0]).toEqual({ streak: 1, boostPercent: 1, durationMinutes: 60, crateRarityBonus: 1 });
        expect(rewards[9]).toEqual({ streak: 10, boostPercent: 10, durationMinutes: 80, crateRarityBonus: 1.09 });
        expect(rewards[99]).toEqual({ streak: 100, boostPercent: 100, durationMinutes: 260, crateRarityBonus: 1.99 });
    });

    test("every additional streak vote improves high-rarity odds", () => {
        const chance = (streak: number) => {
            const weights = lootboxRewardRarityWeights(Rarity.Rare, voteCrateRarityBonus(streak));
            return weights.slice(3).reduce((a, b) => a + b, 0) / weights.reduce((a, b) => a + b, 0);
        };
        expect(chance(2)).toBeGreaterThan(chance(1));
        expect(chance(101)).toBeGreaterThan(chance(100));
    });

    test("message boost multiplies actual XP and cash after ordinary bonuses", () => {
        const player = new Player("Test", "1", { skills: ["extra_income"] });
        const reward = player.assignRandomExperienceAndBalance(() => 0, 1.2);
        expect(reward.experienceAwarded).toBe(18);
        expect(reward.balanceAwarded).toBe(90);
        expect(player.balance).toBe(90);
    });

    test.each([
        [23 * 60 * 60 * 1000, 5, 6, 10, 2, 1.08, 185],
        [35 * 60 * 60 * 1000, 5, 6, 10, 2, 1.08, 185],
        [36 * 60 * 60 * 1000, 5, 1, 10, 2, 1.03, 180],
        [23 * 60 * 60 * 1000, 9, 10, 9, 1, 1.1, 80],
    ])("records vote with elapsed %i ms atomically", async (elapsed, oldStreak, newStreak, total, crates, multiplier, minutes) => {
        const now = new Date("2026-01-02T00:00:00Z");
        const query = vi.fn(async (sql: string) => {
            if (sql.includes("INSERT INTO vote_events")) return { rowCount: 1, rows: [{ id: "1" }] };
            if (sql.includes("SELECT * FROM player_votes")) return { rows: [{
                total_votes: total - 1, streak: oldStreak, last_vote_at: new Date(now.getTime() - elapsed),
            }] };
            return { rowCount: 1, rows: [] };
        });
        db.connect.mockResolvedValue({ query, release: vi.fn() });
        expect(await recordVote({ id: "1", playerId: "2", createdAt: now }))
            .toEqual({ crateCount: crates, multiplier, durationMinutes: minutes });
        const update = query.mock.calls.find(call => call[0].includes("UPDATE player_votes"));
        expect(update?.[1]).toEqual(["2", total, newStreak, now, multiplier, minutes]);
        const insert = query.mock.calls.find(call => call[0].includes("INSERT INTO player_vote_crates"));
        expect(insert?.[1]).toEqual(["2", newStreak, crates]);
        expect(query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
    });

    test("a late older vote still grants its crates without changing the newer streak or boost", async () => {
        const now = new Date("2026-01-02T00:00:00Z");
        const query = vi.fn(async (sql: string) => {
            if (sql.includes("INSERT INTO vote_events")) return { rowCount: 1, rows: [{ id: "1" }] };
            if (sql.includes("SELECT * FROM player_votes")) return { rows: [{
                total_votes: 9, streak: 4, last_vote_at: new Date(now.getTime() + 60_000), boost_multiplier: 1.04,
            }] };
            return { rowCount: 1, rows: [] };
        });
        db.connect.mockResolvedValue({ query, release: vi.fn() });
        expect(await recordVote({ id: "1", playerId: "2", createdAt: now })).toEqual({ crateCount: 2, multiplier: 1.04, durationMinutes: 0 });
        expect(query.mock.calls.find(call => call[0].includes("UPDATE player_votes"))?.[1]).toEqual(["2", 10]);
        expect(query.mock.calls.find(call => call[0].includes("INSERT INTO player_vote_crates"))?.[1]).toEqual(["2", 4, 2]);
        expect(query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
    });

    test("duplicate deliveries do not grant any reward", async () => {
        const query = vi.fn(async (sql: string) => sql.includes("INSERT INTO vote_events")
            ? { rowCount: 0, rows: [] } : { rowCount: 1, rows: [] });
        db.connect.mockResolvedValue({ query, release: vi.fn() });
        expect(await recordVote({ id: "1", playerId: "2", createdAt: new Date() })).toBe("duplicate");
        expect(query.mock.calls.some(call => call[0].includes("player_vote_crates"))).toBe(false);
        expect(query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
    });
});
