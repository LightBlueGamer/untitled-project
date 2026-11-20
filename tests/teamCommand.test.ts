import { afterEach, describe, expect, test, vi } from "vitest";
import type { AutocompleteInteraction, ChatInputCommandInteraction } from "discord.js";

vi.mock("../src/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
vi.mock("../src/teamStorage.js", async importOriginal => ({
    ...await importOriginal<typeof import("../src/teamStorage.js")>(),
    getCompanionTeam: vi.fn(),
    changeCompanionTeam: vi.fn(),
}));

import Player from "../src/classes/Player.js";
import { changeCompanionTeam, getCompanionTeam } from "../src/teamStorage.js";
import command from "../src/bot/commands/team.js";
import autocomplete from "../src/bot/events/autoCompleteInteraction.js";

afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(getCompanionTeam).mockReset();
    vi.mocked(changeCompanionTeam).mockReset();
    delete process.env.WEBSITE_URL;
});

describe("team Discord commands", () => {
    test("views another player's team without creating the viewer and shows variant stats", async () => {
        process.env.WEBSITE_URL = "https://game.example";
        const get = vi.spyOn(Player, "get");
        vi.spyOn(Player, "findById").mockResolvedValue(new Player("Other", "other"));
        vi.mocked(getCompanionTeam).mockResolvedValue(["mossprout~gold", "mossprout~gold"]);
        const editReply = vi.fn();
        await command.execute({
            user: { id: "owner" }, client: {}, deferReply: vi.fn(), editReply,
            options: { getSubcommand: () => "view", getUser: () => ({ id: "other" }) },
        } as unknown as ChatInputCommandInteraction);
        expect(get).not.toHaveBeenCalled();
        expect(getCompanionTeam).toHaveBeenCalledWith("other");
        const result = editReply.mock.calls[0][0];
        const embed = result.embeds[0].toJSON();
        expect(embed.description).toContain("Gold Mossprout");
        expect(embed.description).toContain("HP 56.25");
        expect(embed.footer.text).toBe("2/5 companions");
        expect(result.components[0].toJSON().components[0].url).toBe("https://game.example/leaderboard?id=other");
    });

    test("adds and removes from the caller's team and reports ownership conflicts", async () => {
        vi.spyOn(Player, "get").mockResolvedValue(new Player("Owner", "owner"));
        vi.mocked(changeCompanionTeam).mockResolvedValueOnce("added").mockResolvedValueOnce("unowned").mockResolvedValueOnce("removed");
        const editReply = vi.fn();
        const base = { user: { id: "owner" }, client: {}, deferReply: vi.fn(), editReply };
        const add = { ...base, options: { getSubcommand: () => "add", getString: () => "mossprout~silver" } };
        await command.execute(add as unknown as ChatInputCommandInteraction);
        expect(changeCompanionTeam).toHaveBeenLastCalledWith("owner", { action: "add", key: "mossprout~silver" });
        await command.execute(add as unknown as ChatInputCommandInteraction);
        expect(editReply).toHaveBeenLastCalledWith(expect.stringContaining("available copy"));
        await command.execute({ ...base, options: { getSubcommand: () => "remove", getInteger: () => 2 } } as unknown as ChatInputCommandInteraction);
        expect(changeCompanionTeam).toHaveBeenLastCalledWith("owner", { action: "remove", slot: 2 });
        expect(editReply).toHaveBeenLastCalledWith("Companion removed from your team.");
    });

    test("autocomplete only lists owned copies not already in the team", async () => {
        vi.spyOn(Player, "findById").mockResolvedValue(new Player("Owner", "owner", {}, [
            { key: "mossprout", quantity: 2 }, { key: "mossprout~gold", quantity: 1 }, { key: "coinling", quantity: 1 },
        ]));
        vi.mocked(getCompanionTeam).mockResolvedValue(["mossprout", "mossprout~gold"]);
        const respond = vi.fn();
        await autocomplete.execute({
            commandName: "team", user: { id: "owner" }, respond,
            options: { getSubcommand: () => "add", getFocused: () => "moss" },
        } as unknown as AutocompleteInteraction);
        expect(respond).toHaveBeenCalledWith([{ name: "Mossprout · 1 available", value: "mossprout" }]);
    });

    test("autocomplete includes owned retired companions", async () => {
        vi.spyOn(Player, "findById").mockResolvedValue(new Player("Owner", "owner", {}, [{ key: "old_companion", quantity: 1 }]));
        vi.mocked(getCompanionTeam).mockResolvedValue([]);
        const respond = vi.fn();
        await autocomplete.execute({
            commandName: "team", user: { id: "owner" }, respond,
            options: { getSubcommand: () => "add", getFocused: () => "old" },
        } as unknown as AutocompleteInteraction);
        expect(respond).toHaveBeenCalledWith([{ name: "old_companion (retired) · 1 available", value: "old_companion" }]);
    });
});
