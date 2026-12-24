import { afterEach, describe, expect, test, vi } from "vitest";
import type { ChatInputCommandInteraction } from "discord.js";

vi.mock("../src/game/guilds/guildLevelStorage.js", () => ({
    getGuildLevelSettings: vi.fn(),
    getGuildLevelPlayer: vi.fn(),
    getGuildLevelLeaderboard: vi.fn(),
}));
const identity = vi.hoisted(() => ({ names: vi.fn(async () => new Map<string, string>()) }));
vi.mock("../src/web/anonymousPlayers.js", () => ({ anonymousName: "Anonymous", anonymousNames: identity.names }));
import command from "../src/bot/commands/server-level.js";
import { getGuildLevelLeaderboard, getGuildLevelPlayer, getGuildLevelSettings } from "../src/game/guilds/guildLevelStorage.js";

afterEach(() => vi.resetAllMocks());

function interaction(guildId: string | null, subcommand = "profile") {
    return {
        guildId, user: { id: "1" },
        options: { getSubcommand: () => subcommand, getUser: () => null },
        reply: vi.fn(), deferReply: vi.fn(), editReply: vi.fn(),
    };
}

describe("server level commands", () => {
    test("requires a server and an enabled module", async () => {
        const dm = interaction(null);
        await command.execute(dm as unknown as ChatInputCommandInteraction);
        expect(dm.reply).toHaveBeenCalledWith(expect.objectContaining({ content: "Use this command in a server." }));
        const server = interaction("100");
        vi.mocked(getGuildLevelSettings).mockResolvedValue({ enabled: false, channelId: null, levelFormula: "10", messageFormula: "15" });
        await command.execute(server as unknown as ChatInputCommandInteraction);
        expect(server.editReply).toHaveBeenCalledWith("Server leveling is not enabled here.");
    });

    test("shows guild-specific profile and leaderboard without pinging players", async () => {
        vi.mocked(getGuildLevelSettings).mockResolvedValue({ enabled: true, channelId: null, levelFormula: "level * 100", messageFormula: "15" });
        vi.mocked(getGuildLevelPlayer).mockResolvedValue({ userId: "1", level: 2, prestige: 1, experience: 5 });
        vi.mocked(getGuildLevelLeaderboard).mockResolvedValue([
            { userId: "1", level: 2, prestige: 1, experience: 5 }, { userId: "2", level: 1, prestige: 1, experience: 5 },
        ]);
        identity.names.mockResolvedValue(new Map([["2", "Anonymous"]]));
        const profile = interaction("100");
        await command.execute(profile as unknown as ChatInputCommandInteraction);
        expect(getGuildLevelPlayer).toHaveBeenCalledWith("100", "1");
        expect(profile.editReply).toHaveBeenCalledWith(expect.objectContaining({
            content: expect.stringContaining("prestige 1, level 2, 5 / 200 XP"), allowedMentions: { parse: [] },
        }));
        const board = interaction("200", "leaderboard");
        await command.execute(board as unknown as ChatInputCommandInteraction);
        expect(getGuildLevelLeaderboard).toHaveBeenCalledWith("200");
        expect(board.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining("<@1>"), allowedMentions: { parse: [] } }));
        expect(board.editReply.mock.calls[0][0].content).toContain("2. **Anonymous** —");
        expect(board.editReply.mock.calls[0][0].content).not.toContain("<@2>");
    });
});
