import { afterEach, describe, expect, test, vi } from "vitest";

const db = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn() }));
vi.mock("../src/core/database.js", () => ({ getPool: () => db, getCache: vi.fn() }));

import Player from "../src/classes/Player.js";
import { defaultLevelFormula, defaultMessageFormula, evaluateGuildFormula, legacyDefaultLevelFormula, validateGuildFormula } from "../src/game/guilds/guildFormula.js";
import { advanceGuildLevel, awardGuildMessageXp, getGuildLevelSettings, type GuildLevelSettings } from "../src/game/guilds/guildLevelStorage.js";
import { crossedReward } from "../src/game/guilds/guildRewardStorage.js";

const settings: GuildLevelSettings = { enabled: true, channelId: null, levelFormula: defaultLevelFormula, messageFormula: defaultMessageFormula };
const player = { userId: "1", level: 1, prestige: 0, experience: 0 };

afterEach(() => vi.resetAllMocks());

describe("server leveling formulas", () => {
    test("matches the global level curve and supports configurable arithmetic", () => {
        const global = new Player("Test", "1");
        for (const level of [1, 10, 11, 20, 50, 100]) {
            expect(evaluateGuildFormula(defaultLevelFormula, { level, prestige: 0, baseXp: 0 }, "level"))
                .toBe(global.xpForNextLevel(level));
        }
        expect(evaluateGuildFormula("baseXp * 1.5 + prestige", { level: 4, prestige: 2, baseXp: 15 }, "message")).toBe(25);
        expect(evaluateGuildFormula("2 ^ 3 ^ 2", { level: 1, prestige: 0, baseXp: 15 }, "level")).toBe(512);
    });

    test.each(["process.exit()", "level / 0", "0", "baseXp", "1 +", "2 ^ 10000", "random(1, 3)", "floor(level)", "ceil(level)"])(
        "rejects unsafe or invalid level formula %s", formula => {
            expect(() => validateGuildFormula(formula, "level")).toThrow();
        },
    );
    test.each(["-1", "100001", "baseXp / (level - 1)", "random(5, 1)", "random(1.5, 3)", "random(1)", "floor(baseXp)"])(
        "rejects invalid message formula %s", formula => {
            expect(() => validateGuildFormula(formula, "message")).toThrow();
        },
    );

    test("rounds custom formulas to nearest and rolls inclusive integer random bounds", () => {
        const variables = { level: 1, prestige: 0, baseXp: 15 };
        expect(evaluateGuildFormula("10 / 4", variables, "level")).toBe(3);
        expect(evaluateGuildFormula("12.49", variables, "message")).toBe(12);
        expect(evaluateGuildFormula("12.5", variables, "message")).toBe(13);
        expect(evaluateGuildFormula("random(15, 40)", variables, "message", () => 0)).toBe(15);
        expect(evaluateGuildFormula("random(15, 40)", variables, "message", () => 0.999999)).toBe(40);
        expect(evaluateGuildFormula("random(15, 40) + level", variables, "message", () => 0)).toBe(16);
        expect(() => validateGuildFormula("random(15, 40)", "message")).not.toThrow();
    });

    test("keeps the previous default curve and existing custom rounding expressions usable", async () => {
        const variables = { level: 11, prestige: 1, baseXp: 15 };
        expect(evaluateGuildFormula(legacyDefaultLevelFormula, variables, "level"))
            .toBe(new Player("Test", "1").xpForNextLevel(11));
        expect(() => validateGuildFormula("floor(baseXp / 2)", "message", true)).not.toThrow();
        expect(evaluateGuildFormula("floor(baseXp / 2)", variables, "message")).toBe(7);
        db.query.mockResolvedValue({ rows: [{
            enabled: true, channel_id: null, level_formula: legacyDefaultLevelFormula, message_formula: "baseXp",
        }] });
        expect((await getGuildLevelSettings("1")).levelFormula).toBe(defaultLevelFormula);
    });
});

describe("server progression", () => {
    test("matches only crossed milestones, including the prestige boundary", () => {
        const start = { ...player, prestige: 1, level: 19 };
        const end = { ...player, prestige: 2, level: 1 };
        expect(crossedReward({ prestige: 1, level: 20 }, start, end)).toBe(true);
        expect(crossedReward({ prestige: 2, level: 1 }, start, end)).toBe(true);
        expect(crossedReward({ prestige: 2, level: 4 }, start, end)).toBe(false);
        expect(crossedReward({ prestige: 1, level: 4 }, { ...start, level: 3 }, { ...start, level: 5 })).toBe(true);
        expect(crossedReward({ prestige: 2, level: 4 }, { ...start, level: 3 }, { ...start, level: 5 })).toBe(false);
        expect(crossedReward({ prestige: null, level: 4 }, { ...start, level: 5 }, { ...start, level: 1 })).toBe(false);
        expect(crossedReward({ prestige: 0, level: null }, player, player, true)).toBe(true);
    });
    test("awards custom XP, advances levels and automatically prestiges with reset", () => {
        const custom = { ...settings, levelFormula: "10", messageFormula: "baseXp + prestige" };
        expect(advanceGuildLevel(player, custom, 25)).toMatchObject({
            awarded: 25, levelsGained: 2, player: { level: 3, experience: 5, prestige: 0 },
        });
        expect(advanceGuildLevel({ ...player, level: 9, experience: 8 }, custom, 15)).toMatchObject({
            prestiged: true, player: { level: 1, experience: 0, prestige: 1 },
        });
        expect(advanceGuildLevel({ ...player, level: 19, prestige: 1, experience: 8 }, custom, 15)).toMatchObject({
            prestiged: true, player: { level: 1, experience: 0, prestige: 2 },
        });
    });

    test("uses a random message formula when advancing server progress", () => {
        const random = vi.spyOn(Math, "random").mockReturnValue(0.9999);
        const result = advanceGuildLevel(player, { ...settings, messageFormula: "random(15, 40)" }, 20);
        expect(result).toMatchObject({ awarded: 40, player: { experience: 40 } });
        random.mockRestore();
    });

    test("enforces the guild-specific cooldown and rolls back failed awards", async () => {
        db.query.mockResolvedValue({ rows: [{ enabled: true, channel_id: null, level_formula: "10", message_formula: "baseXp" }] });
        let eligible = true;
        const query = vi.fn(async (sql: string) => {
            if (sql.includes("FROM guild_level_settings")) return { rows: [{ enabled: true, channel_id: null, level_formula: "10", message_formula: "baseXp" }] };
            if (sql.includes("FROM guild_level_players")) return { rows: [{ user_id: "1", level: 1, prestige: 0, experience: "0", eligible }] };
            return { rows: [] };
        });
        const client = { query, release: vi.fn() };
        db.connect.mockResolvedValue(client);
        expect(await awardGuildMessageXp("server-a", "1", 15)).toMatchObject({ player: { level: 2, experience: 5 } });
        expect(query).toHaveBeenCalledWith(expect.stringContaining("FOR UPDATE"), ["server-a", "1"]);
        expect(query).toHaveBeenCalledWith(expect.stringContaining("UPDATE guild_level_players"), ["server-a", "1", 2, 0, 5]);
        eligible = false;
        query.mockClear();
        expect(await awardGuildMessageXp("server-b", "1", 15)).toBeNull();
        expect(query).toHaveBeenCalledWith(expect.stringContaining("FOR UPDATE"), ["server-b", "1"]);
        expect(query).not.toHaveBeenCalledWith(expect.stringContaining("UPDATE guild_level_players"), expect.anything());
        eligible = true;
        query.mockImplementationOnce(async () => ({ rows: [] }))
            .mockImplementationOnce(async () => ({ rows: [{ enabled: true, channel_id: null, level_formula: "0", message_formula: "baseXp" }] }));
        await expect(awardGuildMessageXp("server-a", "1", 15)).rejects.toThrow();
        expect(query).toHaveBeenCalledWith("ROLLBACK");
        expect(client.release).toHaveBeenCalled();
    });

    test("does not create progress for disabled servers", async () => {
        db.query.mockResolvedValue({ rows: [] });
        expect(await awardGuildMessageXp("server-a", "1", 15)).toBeNull();
        expect(db.connect).not.toHaveBeenCalled();
    });
});
