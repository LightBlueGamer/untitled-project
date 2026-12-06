import { afterEach, describe, expect, test, vi } from "vitest";
import type { Guild } from "discord.js";

vi.mock("../src/game/guilds/guildLevelStorage.js", () => ({ getGuildLevelSettings: vi.fn() }));
import { getGuildLevelSettings } from "../src/game/guilds/guildLevelStorage.js";
import { announceLevelUp } from "../src/bot/levelUp.js";

afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

describe("level-up announcement routing", () => {
    test("keeps configured-channel messages and expires messages with no channel", async () => {
        vi.useFakeTimers();
        const send = vi.fn().mockResolvedValue({});
        const guild = { id: "1", channels: { fetch: vi.fn().mockResolvedValue({ isSendable: () => true, send }) } } as unknown as Guild;
        const deleted = vi.fn().mockResolvedValue(undefined);
        const fallback = vi.fn().mockResolvedValue(deleted);
        vi.mocked(getGuildLevelSettings).mockResolvedValue({ enabled: false, channelId: "9", levelFormula: "", messageFormula: "" });
        await announceLevelUp(guild, { content: "Global level up" }, fallback);
        await announceLevelUp(guild, { content: "Server level up" }, fallback, "9");
        await vi.advanceTimersByTimeAsync(120_000);
        expect(send).toHaveBeenCalledTimes(2);
        expect(fallback).not.toHaveBeenCalled();
        expect(deleted).not.toHaveBeenCalled();
        await announceLevelUp(guild, { content: "Temporary" }, fallback, null);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(deleted).toHaveBeenCalledOnce();
    });

    test("reports an unavailable configured channel and keeps the fallback message", async () => {
        vi.useFakeTimers();
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        const guild = { channels: { fetch: vi.fn().mockResolvedValue(null) } } as unknown as Guild;
        const deleted = vi.fn();
        const fallback = vi.fn().mockResolvedValue(deleted);
        await announceLevelUp(guild, { content: "Level up" }, fallback, "9");
        expect(logged).toHaveBeenCalled();
        expect(fallback).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining("Could not send") }));
        await vi.advanceTimersByTimeAsync(120_000);
        expect(deleted).not.toHaveBeenCalled();
        logged.mockRestore();
    });

    test("reports unavailable settings without deleting the fallback", async () => {
        vi.useFakeTimers();
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        vi.mocked(getGuildLevelSettings).mockRejectedValue(new Error("database offline"));
        const deleted = vi.fn();
        const fallback = vi.fn().mockResolvedValue(deleted);
        await announceLevelUp({ id: "1" } as Guild, { content: "Level up" }, fallback);
        expect(fallback).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining("Could not load") }));
        await vi.advanceTimersByTimeAsync(120_000);
        expect(deleted).not.toHaveBeenCalled();
        logged.mockRestore();
    });
});
