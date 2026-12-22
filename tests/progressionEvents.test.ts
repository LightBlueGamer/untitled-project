import { afterEach, describe, expect, test, vi } from "vitest";
import type { ButtonInteraction, Message } from "discord.js";

vi.mock("../src/core/database.js", () => ({
    getPool: vi.fn(),
    getCache: vi.fn(),
}));
const diagnostics = vi.hoisted(() => ({ debugLog: vi.fn(), isDebugEnabled: vi.fn() }));
vi.mock("../src/web/debugSettings.js", () => diagnostics);
vi.mock("../src/game/items/lootboxStorage.js", () => ({
    getLootboxBonuses: vi.fn(async () => ({ lootboxDrop: 1, lootboxRarity: 1, lootboxReward: 1, lootboxFind: 1 })),
    savePlayerWithLootbox: vi.fn(async (player: Player) => player.save()),
}));
vi.mock("../src/resources/lootboxes.js", async importOriginal => ({
    ...await importOriginal<typeof import("../src/resources/lootboxes.js")>(),
    lootboxDropChance: vi.fn(() => 0),
}));
vi.mock("../src/game/guilds/guildLevelStorage.js", () => ({
    awardGuildMessageXp: vi.fn(),
    getGuildLevelSettings: vi.fn(),
}));
vi.mock("../src/game/players/voteStorage.js", () => ({
    getVoteMultiplier: vi.fn(async () => 1),
}));

import Player, { PlayerConflictError } from "../src/classes/Player.js";
import messageEvent from "../src/bot/events/messageCreate.js";
import buttonEvent from "../src/bot/events/buttonInteraction.js";
import { PrestigeBuffs } from "../src/resources/prestigeBuffs.js";
import { getLootboxBonuses, savePlayerWithLootbox } from "../src/game/items/lootboxStorage.js";
import { lootboxDropChance } from "../src/resources/lootboxes.js";
import { awardGuildMessageXp, getGuildLevelSettings } from "../src/game/guilds/guildLevelStorage.js";
import { getVoteMultiplier } from "../src/game/players/voteStorage.js";

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    diagnostics.debugLog.mockClear();
    diagnostics.isDebugEnabled.mockReset();
    vi.mocked(awardGuildMessageXp).mockReset();
    vi.mocked(getGuildLevelSettings).mockReset();
});

describe("progression events", () => {
    test("applies an active vote boost to saved message rewards", async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, "random").mockReturnValue(0);
        vi.mocked(getVoteMultiplier).mockResolvedValueOnce(1.2);
        const player = new Player("Test", "vote-boost-player");
        vi.spyOn(Player, "get").mockResolvedValue(player);
        vi.spyOn(player, "save").mockResolvedValue();
        await messageEvent.execute({
            member: { id: player.id, user: { bot: false } }, client: {}, channel: { send: vi.fn() },
        } as unknown as Message);
        expect(player.experience).toBe(18);
        expect(player.balance).toBe(60);
        expect(getVoteMultiplier).toHaveBeenCalledWith(player.id);
    });

    test("awards and announces server progression independently of the global cooldown", async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, "random").mockReturnValue(0);
        const player = new Player("Test", "guild-level-player");
        vi.spyOn(Player, "get").mockResolvedValue(player);
        const save = vi.spyOn(player, "save").mockResolvedValue();
        const send = vi.fn().mockResolvedValue({ delete: vi.fn() });
        vi.mocked(awardGuildMessageXp).mockResolvedValueOnce({
            player: { userId: player.id, level: 2, prestige: 0, experience: 0 },
            awarded: 15, levelsGained: 1, prestiged: false,
            settings: { enabled: true, channelId: "9", levelFormula: "10", messageFormula: "baseXp" },
        }).mockResolvedValue(null);
        const message = {
            member: { id: player.id, user: { bot: false }, toString: () => "<@guild-level-player>" },
            guildId: "123", guild: { id: "123", channels: { fetch: vi.fn().mockResolvedValue({ isSendable: () => true, send }) } },
            client: {}, channel: { send: vi.fn() },
        } as unknown as Message;
        await messageEvent.execute(message);
        await messageEvent.execute(message);
        expect(awardGuildMessageXp).toHaveBeenCalledTimes(2);
        expect(awardGuildMessageXp).toHaveBeenCalledWith("123", player.id, 15);
        expect(save).toHaveBeenCalledOnce();
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining("server level 2") }));
    });

    test("sends level-ups to the selected permanent channel and keeps the first-session guide in the source channel", async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, "random").mockReturnValue(0);
        vi.mocked(awardGuildMessageXp).mockResolvedValue(null);
        vi.mocked(getGuildLevelSettings).mockResolvedValue({ enabled: false, channelId: "9", levelFormula: "", messageFormula: "" });
        const player = new Player("Test", "global-channel-player", { experience: 75 });
        vi.spyOn(Player, "get").mockResolvedValue(player);
        vi.spyOn(player, "save").mockResolvedValue();
        const send = vi.fn().mockResolvedValue({ delete: vi.fn() });
        const originalSend = vi.fn();
        await messageEvent.execute({
            member: { id: player.id, user: { bot: false }, toString: () => "<@global-channel-player>" },
            guildId: "123", guild: { id: "123", channels: { fetch: vi.fn().mockResolvedValue({ isSendable: () => true, send }) } },
            client: {}, channel: { send: originalSend },
        } as unknown as Message);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining("leveled up") }));
        expect(originalSend).toHaveBeenCalledWith(expect.objectContaining({
            embeds: [expect.objectContaining({ data: expect.objectContaining({ title: "Welcome: check your progress" }) })],
        }));
        await vi.advanceTimersByTimeAsync(30_000);
        expect((await send.mock.results[0].value).delete).not.toHaveBeenCalled();
    });

    test("shows a permanent first-session guide on the first level-up for an existing high-level player", async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, "random").mockReturnValue(0);
        const player = new Player("Test", "first-session-flow", {
            level: 5,
        });
        player.addExperience(player.xpForNextLevel(5) - 15);
        vi.spyOn(Player, "get").mockResolvedValue(player);
        const save = vi.spyOn(player, "save").mockResolvedValue();
        const deleteMessage = vi.fn().mockResolvedValue(undefined);
        const send = vi.fn().mockResolvedValue({ delete: deleteMessage });
        const message = {
            member: { id: player.id, user: { bot: false }, toString: () => `<@${player.id}>` },
            client: {}, channel: { send },
        } as unknown as Message;

        await messageEvent.execute(message);

        expect(player.level).toBe(6);
        expect(player.hasSeenFirstSessionFlow).toBe(true);
        expect(save).toHaveBeenCalledTimes(2);
        expect(send).toHaveBeenCalledTimes(2);
        expect(send.mock.calls[1][0]).toEqual(expect.objectContaining({
            content: expect.stringMatching(/leveled up to level 6!.*run `\/start` any time/i),
            components: expect.any(Array),
            embeds: [expect.objectContaining({ data: expect.objectContaining({ title: "Welcome: check your progress" }) })],
        }));
        await vi.advanceTimersByTimeAsync(120_000);
        expect(deleteMessage).toHaveBeenCalledOnce();
    });

    test("falls back to DMs for the first-session guide", async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, "random").mockReturnValue(0);
        const player = new Player("Test", "first-session-dm", { level: 5 });
        player.addExperience(player.xpForNextLevel(5) - 15);
        vi.spyOn(Player, "get").mockResolvedValue(player);
        const save = vi.spyOn(player, "save").mockResolvedValue();
        const channelSend = vi.fn()
            .mockResolvedValueOnce({ delete: vi.fn() })
            .mockRejectedValueOnce(new Error("channel unavailable"));
        const dmSend = vi.fn().mockResolvedValue(undefined);
        const message = {
            member: {
                id: player.id,
                user: { bot: false, send: dmSend },
                toString: () => `<@${player.id}>`,
            },
            client: {},
            channel: { send: channelSend },
        } as unknown as Message;

        await messageEvent.execute(message);
        expect(dmSend).toHaveBeenCalledOnce();
        expect(player.hasSeenFirstSessionFlow).toBe(true);
        expect(save).toHaveBeenCalledTimes(2);
    });

    test("retries the first-session guide on the next level-up after channel and DM delivery fail", async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, "random").mockReturnValue(0);
        const player = new Player("Test", "first-session-retry", { level: 5 });
        player.addExperience(player.xpForNextLevel(5) - 15);
        vi.spyOn(Player, "get").mockResolvedValue(player);
        const save = vi.spyOn(player, "save").mockResolvedValue();
        const channelSend = vi.fn()
            .mockResolvedValueOnce({ delete: vi.fn() })
            .mockRejectedValueOnce(new Error("channel unavailable"))
            .mockResolvedValueOnce({ delete: vi.fn() })
            .mockResolvedValueOnce({ delete: vi.fn() });
        const dmSend = vi.fn()
            .mockRejectedValueOnce(new Error("DMs disabled"))
            .mockResolvedValueOnce(undefined);
        const message = {
            member: {
                id: player.id,
                user: { bot: false, send: dmSend },
                toString: () => `<@${player.id}>`,
            },
            client: {},
            channel: { send: channelSend },
        } as unknown as Message;

        await messageEvent.execute(message);
        expect(dmSend).toHaveBeenCalledOnce();
        expect(player.hasSeenFirstSessionFlow).toBe(false);
        expect(save).toHaveBeenCalledOnce();

        player.addExperience(player.xpForNextLevel(6) - 15);
        await vi.advanceTimersByTimeAsync(30_000);
        await messageEvent.execute(message);
        expect(dmSend).toHaveBeenCalledOnce();
        expect(channelSend).toHaveBeenCalledTimes(4);
        expect(player.hasSeenFirstSessionFlow).toBe(true);
        expect(save).toHaveBeenCalledTimes(3);
    });

    test("does not show the automatic first-session guide again after its marker is saved", async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, "random").mockReturnValue(0);
        const player = new Player("Test", "seen-first-session-flow", {
            level: 5,
            hasSeenFirstSessionFlow: true,
        });
        player.addExperience(player.xpForNextLevel(5) - 15);
        vi.spyOn(Player, "get").mockResolvedValue(player);
        vi.spyOn(player, "save").mockResolvedValue();
        const send = vi.fn().mockResolvedValue({ delete: vi.fn() });
        await messageEvent.execute({
            member: { id: player.id, user: { bot: false }, toString: () => `<@${player.id}>` },
            client: {}, channel: { send },
        } as unknown as Message);
        expect(player.level).toBe(6);
        expect(send).toHaveBeenCalledOnce();
    });

    test("DMs the developer the saved reward once, not messages on cooldown", async () => {
        vi.useFakeTimers();
        vi.stubEnv("DEVELOPER_ID", "developer-dm");
        diagnostics.isDebugEnabled.mockResolvedValue(true);
        vi.spyOn(Math, "random").mockReturnValue(0);
        const player = new Player("Test", "developer-dm", { equippedCompanion: "coinling" });
        vi.spyOn(Player, "get").mockResolvedValue(player);
        const save = vi.spyOn(player, "save").mockResolvedValue();
        const dm = vi.fn().mockResolvedValue(undefined);
        const message = {
            member: { id: player.id, user: { bot: false, send: dm } },
            guild: { name: "Test guild" }, channelId: "channel", client: {}, channel: { send: vi.fn() },
        } as unknown as Message;
        await messageEvent.execute(message);
        await messageEvent.execute(message);
        expect(save).toHaveBeenCalledOnce();
        expect(diagnostics.isDebugEnabled).toHaveBeenCalledExactlyOnceWith("reward_dm");
        expect(dm).toHaveBeenCalledExactlyOnceWith("Message reward in Test guild (channel channel): 15 XP and $52.");
    });

    test("does not DM other players or when the setting is disabled or developer ID is missing", async () => {
        vi.useFakeTimers();
        vi.stubEnv("DEVELOPER_ID", "disabled-dm");
        diagnostics.isDebugEnabled.mockResolvedValue(false);
        vi.spyOn(Math, "random").mockReturnValue(0);
        const dm = vi.fn();
        for (const id of ["disabled-dm", "other-dm", "missing-id-dm"]) {
            if (id === "missing-id-dm") vi.stubEnv("DEVELOPER_ID", "");
            const player = new Player("Test", id);
            vi.spyOn(Player, "get").mockResolvedValueOnce(player);
            vi.spyOn(player, "save").mockResolvedValue();
            await messageEvent.execute({
                member: { id, user: { bot: false, send: dm } },
                client: {}, channel: { send: vi.fn() },
            } as unknown as Message);
        }
        expect(diagnostics.isDebugEnabled).toHaveBeenCalledExactlyOnceWith("reward_dm");
        expect(dm).not.toHaveBeenCalled();
    });

    test("does not DM failed rewards and logs DM failures without blocking announcements", async () => {
        vi.useFakeTimers();
        vi.stubEnv("DEVELOPER_ID", "failed-dm");
        diagnostics.isDebugEnabled.mockResolvedValue(true);
        vi.spyOn(Math, "random").mockReturnValue(0);
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const player = new Player("Test", "failed-dm", { experience: 75 });
        const fresh = new Player("Test", "failed-dm", { experience: 75 });
        vi.spyOn(Player, "get").mockResolvedValueOnce(player).mockResolvedValueOnce(fresh);
        vi.spyOn(player, "save").mockRejectedValue(new Error("save failed"));
        vi.spyOn(fresh, "save").mockResolvedValue();
        const dm = vi.fn().mockRejectedValue(new Error("DM blocked"));
        const send = vi.fn().mockResolvedValue({ delete: vi.fn() });
        const message = {
            member: { id: player.id, user: { bot: false, send: dm }, toString: () => "@test" },
            client: {}, channel: { send },
        } as unknown as Message;
        await messageEvent.execute(message);
        expect(dm).not.toHaveBeenCalled();
        await messageEvent.execute(message);
        expect(dm).toHaveBeenCalledOnce();
        expect(error).toHaveBeenCalledWith("Failed to send developer message reward DM:", expect.any(Error));
        expect(send).toHaveBeenCalledTimes(2);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({
            embeds: [expect.objectContaining({ data: expect.objectContaining({ title: "Welcome: check your progress" }) })],
        }));
    });

    test("awards and announces a message lootbox on the eligible roll", async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, "random").mockReturnValue(0);
        vi.mocked(lootboxDropChance).mockReturnValueOnce(1 / 500);
        vi.mocked(getLootboxBonuses).mockResolvedValueOnce({ lootboxDrop: 1, lootboxRarity: 1, lootboxReward: 1, lootboxFind: 1 });
        const player = new Player("Test", "box-message");
        vi.spyOn(Player, "get").mockResolvedValue(player);
        vi.spyOn(player, "save").mockResolvedValue();
        const deleteAnnouncement = vi.fn().mockResolvedValue(undefined);
        const send = vi.fn().mockResolvedValue({ delete: deleteAnnouncement });
        await messageEvent.execute({
            member: { id: player.id, user: { bot: false }, toString: () => "@test" },
            client: {}, channel: { send },
        } as unknown as Message);
        expect(savePlayerWithLootbox).toHaveBeenCalledWith(player, "Common");
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining("Common lootbox") }));
        await vi.advanceTimersByTimeAsync(60_000);
        expect(deleteAnnouncement).toHaveBeenCalledOnce();
        expect(diagnostics.debugLog).toHaveBeenCalledWith("lootboxes", undefined,
            "Message lootbox chance: 0.2% (1 in 500); awarded Common lootbox",
            expect.objectContaining({ userId: player.id }));
    });

    test("a roll at the 1/500 threshold does not award a box", async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, "random").mockReturnValue(0.002);
        vi.mocked(lootboxDropChance).mockReturnValueOnce(1 / 500);
        const player = new Player("Test", "no-box-message");
        vi.spyOn(Player, "get").mockResolvedValue(player);
        const save = vi.spyOn(player, "save").mockResolvedValue();
        const send = vi.fn();
        await messageEvent.execute({
            member: { id: player.id, user: { bot: false } }, client: {}, channel: { send },
        } as unknown as Message);
        expect(save).toHaveBeenCalledOnce();
        expect(send).not.toHaveBeenCalled();
        expect(savePlayerWithLootbox).not.toHaveBeenCalledWith(player, expect.anything());
        expect(diagnostics.debugLog).toHaveBeenCalledWith("lootboxes", undefined,
            "Message lootbox chance: 0.2% (1 in 500); no lootbox",
            expect.objectContaining({ userId: player.id }));
    });

    test("logs the successful retry's boosted lootbox chance exactly once", async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, "random").mockReturnValue(0.9);
        vi.mocked(lootboxDropChance).mockReturnValueOnce(0.002).mockReturnValueOnce(0.004);
        const stale = new Player("Test", "retry-box");
        const fresh = new Player("Test", "retry-box");
        vi.spyOn(Player, "get").mockResolvedValueOnce(stale).mockResolvedValueOnce(fresh);
        vi.spyOn(stale, "save").mockRejectedValue(new PlayerConflictError());
        vi.spyOn(fresh, "save").mockResolvedValue();
        await messageEvent.execute({
            member: { id: "retry-box", user: { username: "Alice", bot: false } },
            guild: { name: "Guild" }, channelId: "channel", client: {}, channel: { name: "general", send: vi.fn() },
        } as unknown as Message);
        const logs = diagnostics.debugLog.mock.calls.filter(call => call[0] === "lootboxes");
        expect(logs).toEqual([["lootboxes", "channel", "Message lootbox chance: 0.4% (1 in 250); no lootbox",
            { userId: "retry-box", username: "Alice", guild: "Guild", channel: "general" }]]);
    });

    test("logs the rounded money actually awarded", async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, "random").mockReturnValue(0);
        const player = new Player("Test", "rounded-money", { equippedCompanion: "coinling" });
        vi.spyOn(Player, "get").mockResolvedValue(player);
        vi.spyOn(player, "save").mockResolvedValue();
        const message = {
            member: { id: "rounded-money", user: { bot: false, username: "Alice" } },
            guild: { name: "Test guild" }, channelId: "channel", client: {}, channel: { name: "general", send: vi.fn() },
        } as unknown as Message;
        await messageEvent.execute(message);
        expect(player.balance).toBe(52);
        expect(diagnostics.debugLog).toHaveBeenCalledWith(
            "rewards", "channel", expect.stringContaining("15 XP, 52 money, 0 skill points"),
            { userId: "rounded-money", username: "Alice", guild: "Test guild", channel: "general" },
        );
    });

    test("retries a level-up after a concurrent skill purchase", async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, "random").mockReturnValue(0);
        const stale = new Player("Test", "retry-level", { experience: 75 });
        const fresh = new Player("Test", "retry-level", {
            experience: 75, skills: ["skill_mastery_1"],
        });
        vi.spyOn(Player, "get").mockResolvedValueOnce(stale).mockResolvedValueOnce(fresh);
        vi.spyOn(stale, "save").mockRejectedValue(new PlayerConflictError());
        vi.spyOn(fresh, "save").mockResolvedValue();
        const send = vi.fn().mockResolvedValue({ delete: vi.fn().mockResolvedValue(undefined) });
        const message = {
            member: { id: "retry-level", user: { bot: false }, toString: () => "@test" },
            client: {},
            channel: { send },
        } as unknown as Message;

        await messageEvent.execute(message);
        expect(fresh.level).toBe(2);
        expect(fresh.skillPoints).toBe(2);
        expect(fresh.save).toHaveBeenCalledTimes(2);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({
            content: expect.stringContaining("earned 2 skill points"),
        }));
        const announcement = send.mock.calls[0][0];
        expect(announcement.components[0].toJSON().components[0].url).toMatch(/\/skills$/);
        const sentMessage = await send.mock.results[0].value;
        await vi.advanceTimersByTimeAsync(119_999);
        expect(sentMessage.delete).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(sentMessage.delete).toHaveBeenCalledOnce();
        expect(diagnostics.debugLog).toHaveBeenCalledWith("rewards", undefined,
            expect.stringContaining("15 XP, 50 money, 2 skill points"), expect.objectContaining({ userId: "retry-level" }));
    });

    test("keeps the same jackpot roll on retry and announces only after saving", async () => {
        vi.useFakeTimers();
        const random = vi.spyOn(Math, "random")
            .mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValueOnce(0)
            .mockReturnValue(0.99);
        const stale = new Player("Test", "retry-jackpot", { skills: ["jackpot"] });
        const fresh = new Player("Test", "retry-jackpot", { skills: ["jackpot"] });
        vi.spyOn(Player, "get").mockResolvedValueOnce(stale).mockResolvedValueOnce(fresh);
        vi.spyOn(stale, "save").mockRejectedValue(new PlayerConflictError());
        vi.spyOn(fresh, "save").mockResolvedValue();
        const send = vi.fn().mockResolvedValue({ delete: vi.fn().mockResolvedValue(undefined) });
        const message = {
            member: { id: "retry-jackpot", user: { bot: false }, toString: () => "@test" },
            client: {}, channel: { send },
        } as unknown as Message;

        await messageEvent.execute(message);
        expect(random).toHaveBeenCalledTimes(4);
        expect(fresh.balance).toBe(5075);
        expect(send).toHaveBeenCalledOnce();
        expect(send).toHaveBeenCalledWith(expect.objectContaining({
            content: expect.stringContaining("Jackpot! You found $5,025"),
        }));
    });

    test("reuses Momentum's roll on retry with the refreshed level requirement", async () => {
        vi.useFakeTimers();
        const random = vi.spyOn(Math, "random").mockReturnValue(0);
        const stale = new Player("Test", "retry-momentum", { level: 2, skills: ["momentum"] });
        const fresh = new Player("Test", "retry-momentum", { level: 5, skills: ["momentum"] });
        vi.spyOn(Player, "get").mockResolvedValueOnce(stale).mockResolvedValueOnce(fresh);
        vi.spyOn(stale, "save").mockRejectedValue(new PlayerConflictError());
        vi.spyOn(fresh, "save").mockResolvedValue();
        const message = {
            member: { id: "retry-momentum", user: { bot: false }, toString: () => "@test" },
            client: {}, channel: { send: vi.fn() },
        } as unknown as Message;

        await messageEvent.execute(message);
        expect(random).toHaveBeenCalledTimes(4);
        expect(fresh.experience).toBe(15 + Math.floor(fresh.xpForNextLevel(5) * 0.01));
        expect(fresh.save).toHaveBeenCalledOnce();
    });

    test("does not announce a jackpot when saving fails", async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, "random").mockReturnValue(0);
        const player = new Player("Test", "failed-jackpot", { skills: ["jackpot"] });
        vi.spyOn(Player, "get").mockResolvedValue(player);
        vi.spyOn(player, "save").mockRejectedValue(new Error("Database unavailable"));
        vi.spyOn(console, "error").mockImplementation(() => {});
        const send = vi.fn();
        const message = {
            member: { id: "failed-jackpot", user: { bot: false } }, client: {}, channel: { send },
        } as unknown as Message;
        await messageEvent.execute(message);
        expect(send).not.toHaveBeenCalled();
        expect(console.error).toHaveBeenCalled();
        expect(diagnostics.debugLog.mock.calls.filter(call => call[0] === "lootboxes")).toHaveLength(0);
    });

    test("special skills only roll for rewarded messages outside the cooldown", async () => {
        vi.useFakeTimers();
        const random = vi.spyOn(Math, "random").mockReturnValue(0);
        const player = new Player("Test", "cooldown-test", { skills: ["jackpot"] });
        vi.spyOn(Player, "get").mockResolvedValue(player);
        const save = vi.spyOn(player, "save").mockResolvedValue();
        const send = vi.fn().mockResolvedValue({ delete: vi.fn().mockResolvedValue(undefined) });
        const message = {
            member: { id: "cooldown-test", user: { bot: false }, toString: () => "@test" },
            client: {}, channel: { send },
        } as unknown as Message;
        await messageEvent.execute(message);
        await messageEvent.execute(message);
        expect(save).toHaveBeenCalledTimes(1);
        expect(random).toHaveBeenCalledTimes(4);
        expect(diagnostics.debugLog.mock.calls.filter(call => call[0] === "lootboxes")).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(30000);
        await messageEvent.execute(message);
        expect(save).toHaveBeenCalledTimes(2);
        expect(random).toHaveBeenCalledTimes(8);
        expect(diagnostics.debugLog.mock.calls.filter(call => call[0] === "lootboxes")).toHaveLength(2);
    });

    test("prestige retries with current skills and resets them before confirming", async () => {
        const buff = PrestigeBuffs[0];
        const stale = new Player("Test", "prestige", {
            level: 10, skills: ["extra_income"], skillPoints: 2,
            temp: { prestigeBuffs: [buff] },
        });
        const fresh = new Player("Test", "prestige", {
            level: 10, skills: ["extra_income", "skill_mastery_1"], skillPoints: 1,
            temp: { prestigeBuffs: [buff] },
        });
        vi.spyOn(Player, "get").mockResolvedValueOnce(stale).mockResolvedValueOnce(fresh);
        vi.spyOn(stale, "save").mockRejectedValue(new PlayerConflictError());
        vi.spyOn(fresh, "save").mockResolvedValue();
        const reply = vi.fn().mockResolvedValue(undefined);
        const interaction = {
            user: { id: "prestige", bot: false }, client: {},
            customId: `prestige_buff_${buff.id}`,
            component: { label: buff.name }, reply,
        } as unknown as ButtonInteraction;

        await buttonEvent.execute(interaction);
        expect(fresh.toJSON()).toMatchObject({ level: 1, prestige: 1, skillPoints: 0, skills: [] });
        expect(fresh.save).toHaveBeenCalledOnce();
        expect(savePlayerWithLootbox).toHaveBeenCalledWith(fresh, expect.any(String));
        expect(diagnostics.debugLog.mock.calls.filter(call => call[0] === "lootboxes")).toEqual([
            ["lootboxes", undefined, expect.stringMatching(/^Prestige lootbox chance: 100% \(guaranteed\); awarded .* lootbox$/),
                expect.objectContaining({ userId: "prestige" })],
        ]);
        expect(reply).toHaveBeenCalledWith(expect.objectContaining({
            content: expect.stringContaining("skills, and skill points have been reset"),
        }));
    });

    test("a stale prestige button cannot reset the tree a second time", async () => {
        const player = new Player("Test", "prestige", { level: 1, skills: ["extra_income"], skillPoints: 4 });
        vi.spyOn(Player, "get").mockResolvedValue(player);
        const save = vi.spyOn(player, "save");
        const reply = vi.fn().mockResolvedValue(undefined);
        const interaction = {
            user: { id: "prestige", bot: false }, client: {},
            customId: "prestige_buff_1", reply,
        } as unknown as ButtonInteraction;

        await buttonEvent.execute(interaction);
        expect(save).not.toHaveBeenCalled();
        expect(player.skills).toEqual(["extra_income"]);
        expect(reply).toHaveBeenCalledWith(expect.objectContaining({
            content: expect.stringContaining("no longer available"),
        }));
    });

    test("starting skill point buff is awarded after the reset and saved", async () => {
        const buff = PrestigeBuffs.find(item => item.id === 27)!;
        const player = new Player("Test", "prestige-start", {
            level: 10, skills: ["extra_income"], skillPoints: 12, temp: { prestigeBuffs: [buff] },
        });
        vi.spyOn(Player, "get").mockResolvedValue(player);
        const save = vi.spyOn(player, "save").mockResolvedValue();
        const reply = vi.fn().mockResolvedValue(undefined);
        await buttonEvent.execute({
            user: { id: player.id, bot: false }, client: {},
            customId: `prestige_buff_${buff.id}`, component: { label: buff.name }, reply,
        } as unknown as ButtonInteraction);
        expect(player.skills).toEqual([]);
        expect(player.skillPoints).toBe(3);
        expect(player.prestigeLevel).toBe(1);
        expect(save).toHaveBeenCalledOnce();
        expect(reply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining(buff.description) }));
    });

    test("prestige reports companions unequipped after losing the skill slot", async () => {
        const buff = PrestigeBuffs[0];
        const player = new Player("Test", "prestige-slots", {
            level: 10, skills: ["companion_bond"], equippedCompanions: ["mossprout", "coinling"],
            temp: { prestigeBuffs: [buff] },
        });
        vi.spyOn(Player, "get").mockResolvedValue(player);
        vi.spyOn(player, "save").mockResolvedValue();
        const reply = vi.fn();
        await buttonEvent.execute({
            user: { id: player.id, bot: false }, client: {},
            customId: `prestige_buff_${buff.id}`, component: { label: buff.name }, reply,
        } as unknown as ButtonInteraction);
        expect(player.equippedCompanions).toEqual(["mossprout"]);
        expect(reply).toHaveBeenCalledWith(expect.objectContaining({
            content: expect.stringContaining("Unequipped due to lost slots: Coinling."),
        }));
    });
});
