import { afterEach, expect, test, vi } from "vitest";
import type { ChatInputCommandInteraction } from "discord.js";

vi.mock("../src/core/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
const identity = vi.hoisted(() => ({ names: vi.fn(async () => new Map<string, string>()) }));
vi.mock("../src/web/anonymousPlayers.js", () => ({ anonymousName: "Anonymous", anonymousNames: identity.names }));
vi.mock("../src/game/economy/robStorage.js", () => ({ robPlayer: vi.fn() }));

import command from "../src/bot/commands/rob.js";
import { robPlayer } from "../src/game/economy/robStorage.js";

afterEach(() => vi.resetAllMocks());

function interaction(bot = false) {
    return {
        user: { id: "1" },
        options: { getUser: vi.fn(() => ({ id: "2", bot })) },
        reply: vi.fn(), deferReply: vi.fn(), editReply: vi.fn(),
    };
}

test("registers the target and reports success without pinging players", async () => {
    expect(command.data.name).toBe("rob");
    expect(command.data.options).toEqual(expect.arrayContaining([expect.objectContaining({ name: "user", required: true })]));
    vi.mocked(robPlayer).mockResolvedValue({ status: "success", amount: 100 });
    identity.names.mockResolvedValue(new Map([["2", "Shadow_Fox"]]));
    const request = interaction();
    await command.execute(request as unknown as ChatInputCommandInteraction);
    expect(robPlayer).toHaveBeenCalledWith("1", "2");
    expect(request.editReply.mock.calls[0][0].content).toBe("<@1> robbed $100 from **Shadow\\_Fox**'s wallet.");
    expect(request.editReply).toHaveBeenCalledWith(expect.objectContaining({
        content: expect.stringContaining("$100"), allowedMentions: { parse: [] },
    }));
});

test.each([
    [{ status: "failed" } as const, "cooldown", "`/scavenge`"],
    [{ status: "target-protected", remainingMs: 61_000 } as const, "1 minute and 1 second", "another player"],
    [{ status: "robber-cooldown", remainingMs: 2000 } as const, "2 seconds", "`/scavenge`"],
    [{ status: "empty-target" } as const, "no money", "`/rob`"],
])("explains an unsuccessful attempt: %s", async (result, message, suggestion) => {
    vi.mocked(robPlayer).mockResolvedValue(result);
    const request = interaction();
    await command.execute(request as unknown as ChatInputCommandInteraction);
    expect(request.editReply).toHaveBeenCalledWith(expect.stringContaining(message));
    expect(request.editReply).toHaveBeenCalledWith(expect.stringContaining(suggestion));
});

test("rejects bot targets and reports unexpected errors", async () => {
    const bot = interaction(true);
    await command.execute(bot as unknown as ChatInputCommandInteraction);
    expect(bot.reply).toHaveBeenCalledWith(expect.objectContaining({ content: "You cannot rob a bot." }));
    expect(robPlayer).not.toHaveBeenCalled();
    const request = interaction();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(robPlayer).mockRejectedValue(new Error("database down"));
    await command.execute(request as unknown as ChatInputCommandInteraction);
    expect(request.editReply).toHaveBeenCalledWith(expect.stringContaining("Could not confirm"));
    expect(log).toHaveBeenCalled();
    log.mockRestore();
});
