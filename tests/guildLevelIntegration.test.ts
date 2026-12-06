import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { Client, type Guild } from "discord.js";

const databaseUrl = process.env.GUILD_LEVEL_TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("server leveling on PostgreSQL", () => {
    let db: typeof import("../src/core/database.js");
    let levels: typeof import("../src/game/guilds/guildLevelStorage.js");
    const guilds = Array.from({ length: 5 }, () => `guild-level-test-${randomUUID()}`);
    const user = `guild-level-test-${randomUUID()}`;
    const settings = { enabled: true, channelId: null, levelFormula: "100", messageFormula: "15" };

    beforeAll(async () => {
        process.env.POSTGRES_URL = databaseUrl;
        process.env.REDIS_URL = "redis://127.0.0.1:1";
        db = await import("../src/core/database.js");
        levels = await import("../src/game/guilds/guildLevelStorage.js");
        await db.initDatabase();
        await levels.saveGuildLevelSettings(guilds[0], settings);
        await levels.saveGuildLevelSettings(guilds[1], settings);
    });

    afterAll(async () => {
        if (!db) return;
        await db.pool.query("DELETE FROM guild_level_rewards WHERE guild_id = ANY($1::text[])", [guilds]);
        await db.pool.query("DELETE FROM guild_level_players WHERE guild_id = ANY($1::text[])", [guilds]);
        await db.pool.query("DELETE FROM guild_level_settings WHERE guild_id = ANY($1::text[])", [guilds]);
        await db.pool.end();
    });

    test("serializes concurrent awards, isolates guilds, and persists settings", async () => {
        const awards = await Promise.all(Array.from({ length: 10 }, () => levels.awardGuildMessageXp(guilds[0], user, 15)));
        expect(awards.filter(Boolean)).toHaveLength(1);
        expect(await levels.getGuildLevelPlayer(guilds[0], user)).toMatchObject({ level: 1, prestige: 0, experience: 15 });
        expect(await levels.awardGuildMessageXp(guilds[1], user, 15)).not.toBeNull();
        expect(await levels.getGuildLevelLeaderboard(guilds[1])).toMatchObject([{ userId: user, experience: 15 }]);
        await levels.saveGuildLevelSettings(guilds[0], { ...settings, enabled: false });
        expect((await levels.getGuildLevelSettings(guilds[0])).enabled).toBe(false);
        expect(await levels.awardGuildMessageXp(guilds[0], user, 15)).toBeNull();
        expect(await levels.getGuildLevelPlayer(guilds[0], user)).toMatchObject({ experience: 15 });
        await levels.saveGuildLevelSettings(guilds[0], settings);
        await db.pool.query(`
            UPDATE guild_level_players SET level = 9, experience = 95, last_awarded_at = NULL
            WHERE guild_id = $1 AND user_id = $2
        `, [guilds[0], user]);
        expect(await levels.awardGuildMessageXp(guilds[0], user, 15)).toMatchObject({ prestiged: true });
        expect(await levels.getGuildLevelPlayer(guilds[0], user)).toMatchObject({ prestige: 1, level: 1, experience: 0 });
    });

    test("preserves old default curves and applies reset and random formulas", async () => {
        const { defaultLevelFormula, legacyDefaultLevelFormula } = await import("../src/game/guilds/guildFormula.js");
        await levels.saveGuildLevelSettings(guilds[2], {
            ...settings, levelFormula: legacyDefaultLevelFormula, messageFormula: "baseXp",
        });
        expect((await levels.getGuildLevelSettings(guilds[2])).levelFormula).toBe(defaultLevelFormula);
        expect(await levels.awardGuildMessageXp(guilds[2], user, 15)).toMatchObject({ awarded: 15 });
        await levels.saveGuildLevelSettings(guilds[2], {
            ...settings, levelFormula: defaultLevelFormula, messageFormula: "random(20, 20)",
        });
        await db.pool.query("UPDATE guild_level_players SET last_awarded_at = NULL WHERE guild_id = $1 AND user_id = $2", [guilds[2], user]);
        expect(await levels.awardGuildMessageXp(guilds[2], user, 15)).toMatchObject({ awarded: 20, player: { experience: 35 } });
    });

    test("queues exact retroactive matches and crossed milestones atomically", async () => {
        const rewards = await import("../src/game/guilds/guildRewardStorage.js");
        const guild = guilds[3];
        await levels.saveGuildLevelSettings(guild, settings);
        await db.pool.query("INSERT INTO guild_level_players (guild_id, user_id, prestige, level, experience) VALUES ($1, $2, 1, 4, 0), ($1, $3, 2, 4, 0)", [guild, user, `${user}-other`]);
        await rewards.addGuildReward(guild, 1, 4, "role-a");
        expect((await rewards.listGuildRewards(guild))[0].pending).toBe(1);
        await rewards.addGuildReward(guild, 1, 6, "role-b");
        const before = { userId: user, prestige: 1, level: 4, experience: 0 };
        const after = { ...before, level: 7 };
        await expect(levels.editGuildLevelPlayer(guild, before, after, new Set(["role-a"]))).rejects.toThrow("role hierarchy");
        expect(await levels.getGuildLevelPlayer(guild, user)).toEqual(before);
        expect(await levels.editGuildLevelPlayer(guild, before, after, new Set(["role-a", "role-b"]))).toBe(true);
        expect(await levels.editGuildLevelPlayer(guild, before, after, new Set(["role-a", "role-b"]))).toBe(false);
        expect((await rewards.listGuildRewards(guild)).map(reward => reward.pending)).toEqual([1, 1]);
        await expect(levels.editGuildLevelPlayer(guild, after, { ...after, experience: 100 }, new Set())).rejects.toThrow("XP below");
        const updated = { ...after, level: 9 };
        await Promise.all([
            rewards.addGuildReward(guild, 1, 9, "role-c"),
            levels.editGuildLevelPlayer(guild, after, updated, new Set(["role-a", "role-b", "role-c"])),
        ]);
        expect((await rewards.listGuildRewards(guild)).map(reward => reward.pending)).toEqual([1, 1, 1]);
        expect(await levels.editGuildLevelPlayer(guild, updated, { ...updated, prestige: 0, level: 1 }, new Set())).toBe(true);
        expect((await rewards.listGuildRewards(guild)).map(reward => reward.pending)).toEqual([1, 1, 1]);
    });

    test("queues rewards on a new player's first award and at automatic prestige", async () => {
        const rewards = await import("../src/game/guilds/guildRewardStorage.js");
        const guild = guilds[4];
        await levels.saveGuildLevelSettings(guild, settings);
        await rewards.addGuildReward(guild, 0, 1, "role-start");
        await rewards.addGuildReward(guild, 0, 10, "role-boundary");
        await rewards.addGuildReward(guild, 1, null, "role-prestige");
        await levels.awardGuildMessageXp(guild, user, 15);
        expect((await rewards.listGuildRewards(guild)).map(reward => reward.pending)).toEqual([1, 0, 0]);
        await db.pool.query("UPDATE guild_level_players SET level = 9, experience = 95, last_awarded_at = NULL WHERE guild_id = $1 AND user_id = $2", [guild, user]);
        expect(await levels.awardGuildMessageXp(guild, user, 15)).toMatchObject({ player: { prestige: 1, level: 1 } });
        const configured = await rewards.listGuildRewards(guild);
        expect(configured.map(reward => reward.pending)).toEqual([1, 1, 1]);
        expect(await rewards.removeGuildReward(guild, configured[1].id)).toBe(true);
        expect((await rewards.listGuildRewards(guild)).map(reward => reward.pending)).toEqual([1, 1]);
    });

    test("retries failed role grants and removes successful jobs", async () => {
        const { processGuildReward } = await import("../src/bot/guildRewardWorker.js");
        const client = new Client({ intents: [] });
        const fetchGuild = vi.spyOn(client.guilds, "fetch").mockRejectedValue(new Error("Discord unavailable"));
        const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            expect(await processGuildReward(client)).toBe(true);
            const failed = await db.pool.query("SELECT attempts, last_error FROM guild_level_role_queue WHERE attempts > 0");
            expect(failed.rows).toMatchObject([{ attempts: 1, last_error: "Discord unavailable" }]);
            const add = vi.fn().mockResolvedValue(undefined);
            fetchGuild.mockResolvedValue({
                members: { fetch: vi.fn().mockResolvedValue({ manageable: true, roles: { add } }) },
                roles: { fetch: vi.fn().mockResolvedValue({ managed: false, editable: true }) },
            } as unknown as Guild);
            await db.pool.query("UPDATE guild_level_role_queue SET next_attempt = now()");
            const count = await db.pool.query("SELECT count(*)::int AS count FROM guild_level_role_queue");
            expect(await processGuildReward(client)).toBe(true);
            expect(add).toHaveBeenCalledOnce();
            const remaining = await db.pool.query("SELECT count(*)::int AS count FROM guild_level_role_queue");
            expect(remaining.rows[0].count).toBe(count.rows[0].count - 1);
        } finally {
            errorLog.mockRestore();
            fetchGuild.mockRestore();
            client.destroy();
        }
    });
});
