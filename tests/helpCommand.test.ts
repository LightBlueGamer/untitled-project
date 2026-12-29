import { afterEach, describe, expect, test, vi } from "vitest";
import type { ChatInputCommandInteraction, StringSelectMenuInteraction } from "discord.js";
import command, { createHelpComponents, createHelpEmbed, handleHelpTopic } from "../src/bot/commands/help.js";
import { botActivityText } from "../src/bot/activityText.js";

afterEach(() => {
    delete process.env.WEBSITE_URL;
    delete process.env.DISCORD_REDIRECT_URI;
    vi.restoreAllMocks();
});

describe("help command", () => {
    test("shows first steps with an interactive menu and links to the configured wiki", async () => {
        process.env.WEBSITE_URL = "https://game.example/";
        const reply = vi.fn();
        await command.execute({ reply } as unknown as ChatInputCommandInteraction);

        const response = reply.mock.calls[0][0];
        expect(response.embeds[0].data.title).toBe("Welcome to Prestigious");
        expect(response.embeds[0].data.fields.map((field: { name: string }) => field.name))
            .toEqual(["1. Check your progress", "2. Earn rewards", "3. Build your team"]);
        expect(response.components[0].toJSON().components[0].options.map((option: { value: string }) => option.value))
            .toContain("robbery");
        expect(response.components[1].toJSON().components[0].url).toBe("https://game.example/wiki");
    });

    test("falls back to the Discord redirect URI origin", async () => {
        process.env.DISCORD_REDIRECT_URI = "https://game.example/auth/callback";
        expect(createHelpComponents()[1].toJSON().components[0].url).toBe("https://game.example/wiki");
    });

    test("updates the help embed when a category is selected", async () => {
        const update = vi.fn();
        await handleHelpTopic({
            customId: "help:topic",
            values: ["robbery"],
            update,
        } as unknown as StringSelectMenuInteraction);

        expect(update.mock.calls[0][0].embeds[0].data.title).toBe("Robbery");
        expect(update.mock.calls[0][0].embeds[0].data.fields[0].value).toContain("/rob");
    });

    test("explains how to reopen help for an unavailable category", async () => {
        const reply = vi.fn();
        await handleHelpTopic({
            customId: "help:topic",
            values: ["removed-topic"],
            reply,
        } as unknown as StringSelectMenuInteraction);

        expect(reply.mock.calls[0][0].content).toContain("Run `/help`");
    });

    test("includes the help command in the bot activity", () => {
        expect(botActivityText(12, 340)).toBe("Watching 12 worlds with 340 players! · /help for commands");
        expect(botActivityText(12, 340).length).toBeLessThanOrEqual(128);
    });

    test("builds a help embed for each available category", () => {
        for (const topic of ["overview", "progression", "companions", "items", "lootboxes", "trading", "auctions", "base", "robbery", "voting"]) {
            expect(createHelpEmbed(topic).data.title).toBeTruthy();
        }
    });
});
