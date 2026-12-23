import { afterEach, describe, expect, test, vi } from "vitest";
import type { ChatInputCommandInteraction } from "discord.js";

vi.mock("../src/game/players/voteStorage.js", () => ({ getVoteStatus: vi.fn() }));

import { getVoteStatus } from "../src/game/players/voteStorage.js";
import command from "../src/bot/commands/vote.js";

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

async function run() {
    const editReply = vi.fn();
    await command.execute({
        user: { id: "123" }, deferReply: vi.fn(), editReply,
    } as unknown as ChatInputCommandInteraction);
    return editReply.mock.calls[0][0] as string;
}

describe("vote command", () => {
    test("has no subcommands and shows the current streak with Top.gg and profile links", async () => {
        vi.stubEnv("DISCORD_CLIENT_ID", "456");
        vi.stubEnv("WEBSITE_URL", "https://ledger.example");
        vi.mocked(getVoteStatus).mockResolvedValue({
            total_votes: 10, streak: 3, last_vote_at: new Date(Date.now() - 1000),
            boost_multiplier: 1.05, boost_expires_at: null, boost_active: null,
        });
        expect(command.data.options ?? []).toEqual([]);
        expect(await run()).toBe("**Current vote streak:** 3\nVote on Top.gg: <https://top.gg/bot/456/vote>\n"
            + "Streak rewards and milestones: <https://ledger.example/profile?id=123>");
    });

    test("an expired streak is shown as zero", async () => {
        vi.mocked(getVoteStatus).mockResolvedValue({
            total_votes: 10, streak: 3, last_vote_at: new Date(Date.now() - 37 * 60 * 60 * 1000),
            boost_multiplier: 1.05, boost_expires_at: null, boost_active: null,
        });
        expect(await run()).toContain("**Current vote streak:** 0");
    });
});
