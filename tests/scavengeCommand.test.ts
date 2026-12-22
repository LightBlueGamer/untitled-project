import { afterEach, describe, expect, test, vi } from "vitest";
import type { ChatInputCommandInteraction } from "discord.js";

vi.mock("../src/core/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
vi.mock("../src/game/items/itemStorage.js", () => ({ scavengeForPlayer: vi.fn() }));
vi.mock("../src/game/guilds/guildLevelStorage.js", () => ({ getGuildLevelSettings: vi.fn() }));

import Player from "../src/classes/Player.js";
import { scavengeForPlayer } from "../src/game/items/itemStorage.js";
import { items } from "../src/resources/items.js";
import command from "../src/bot/commands/scavenge.js";
import { levelUpMessage } from "../src/bot/levelUp.js";
import { getGuildLevelSettings } from "../src/game/guilds/guildLevelStorage.js";

afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(getGuildLevelSettings).mockReset();
    vi.useRealTimers();
    delete process.env.WEBSITE_URL;
});

describe("scavenge command", () => {
    test.each([
        [{ status: "sold", proceeds: 1234 }, "Auto-sold", "$1,234"],
        [{ status: "protected" }, "Auto-sell skipped", "protected"],
        [{ status: "protection-unavailable" }, "Auto-sell skipped", "unavailable"],
    ] as const)("reports auto-sale outcome %s", async (autoSale, heading, detail) => {
        const player = new Player("Test", "1");
        const { progression, experienceAwarded } = player.addScavengeExperience(1);
        vi.spyOn(Player, "get").mockResolvedValue(player);
        vi.mocked(scavengeForPlayer).mockResolvedValue({
            status: "found", finds: [{ key: "wild_berries", item: items.wild_berries, price: 4, quantity: 1,
                odds: 123, pinnedIngredient: false, autoSale }], experienceAwarded, progression, equippedTools: [],
            nextScavengeAt: new Date().toISOString(),
        });
        const editReply = vi.fn();
        await command.execute({
            user: { id: "1", toString: () => "<@1>" }, client: {}, deferReply: vi.fn(), editReply,
        } as unknown as ChatInputCommandInteraction);
        const embed = editReply.mock.calls[0][0].embeds[0].toJSON();
        expect(embed.description).toContain(heading);
        expect(embed.description).toContain(detail);
    });

    test("sends scavenging level-ups to the selected permanent channel", async () => {
        vi.useFakeTimers();
        const player = new Player("Test", "1", { experience: 80 });
        const { progression, experienceAwarded } = player.addScavengeExperience(20);
        vi.spyOn(Player, "get").mockResolvedValue(player);
        vi.mocked(scavengeForPlayer).mockResolvedValue({
            status: "found", finds: [{ key: "wild_berries", item: items.wild_berries, price: 4, quantity: 1,
                odds: 123, pinnedIngredient: false }], experienceAwarded, progression, equippedTools: [],
            nextScavengeAt: new Date().toISOString(),
        });
        vi.mocked(getGuildLevelSettings).mockResolvedValue({ enabled: false, channelId: "9", levelFormula: "", messageFormula: "" });
        const send = vi.fn().mockResolvedValue({});
        const followUp = vi.fn();
        const deleted = vi.fn();
        const interaction = {
            user: { id: "1", toString: () => "<@1>" }, client: {}, deferReply: vi.fn(), editReply: vi.fn(), followUp,
            guild: { id: "123", channels: { fetch: vi.fn().mockResolvedValue({ isSendable: () => true, send }) } },
            webhook: { deleteMessage: deleted },
        } as unknown as ChatInputCommandInteraction;
        await command.execute(interaction);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining("leveled up") }));
        expect(followUp).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(deleted).not.toHaveBeenCalled();
    });
    test("publishes a lasting result with item link, actual odds and XP; level-up expires separately", async () => {
        vi.useFakeTimers();
        process.env.WEBSITE_URL = "https://game.example";
        const player = new Player("Test", "1", { experience: 80 });
        const { progression, experienceAwarded } = player.addScavengeExperience(20);
        vi.spyOn(Player, "get").mockResolvedValue(player);
        vi.mocked(scavengeForPlayer).mockResolvedValue({
            status: "found", finds: [
                { key: "wild_berries", item: items.wild_berries, price: 7, quantity: 2, odds: 123.4, pinnedIngredient: true },
                { key: "iron_ore", item: items.iron_ore, price: 18, quantity: 1, odds: 200, pinnedIngredient: false },
            ], experienceAwarded, progression, equippedTools: [],
            nextScavengeAt: new Date().toISOString(),
        });
        const deleted = vi.fn().mockResolvedValue(undefined);
        const deferReply = vi.fn().mockResolvedValue(undefined);
        const editReply = vi.fn().mockResolvedValue(undefined);
        const followUp = vi.fn().mockResolvedValue({ id: "level-up" });
        const interaction = {
            user: { id: "1", toString: () => "<@1>" }, client: {}, deferReply, editReply, followUp,
            webhook: { deleteMessage: deleted },
        } as unknown as ChatInputCommandInteraction;

        await command.execute(interaction);
        expect(deferReply).toHaveBeenCalledWith();
        const embed = editReply.mock.calls[0][0].embeds[0].toJSON();
        expect(embed.description).toContain("**Test** (<@1>)");
        expect(embed.description).toContain("[Wild Berries](https://game.example/item?key=wild_berries) ×2");
        expect(embed.description).toContain("[Iron Ore](https://game.example/item?key=iron_ore) ×1");
        expect(embed.description).toContain("⭐ Needed for a pinned recipe.");
        expect(embed.description).toContain("$7 each");
        expect(embed.description).toContain("1/123 per roll");
        expect(embed.fields).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: "Experience earned", value: "20 XP" }),
        ]));
        const announcement = followUp.mock.calls[0][0];
        expect(announcement.content).toContain("**Test** (<@1>)");
        expect(announcement.components[0].toJSON().components[0].url).toBe("https://game.example/skills");
        await vi.advanceTimersByTimeAsync(119_999);
        expect(deleted).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(deleted).toHaveBeenCalledExactlyOnceWith("level-up");
        expect(editReply).toHaveBeenCalledOnce();
    });

    test("reports the remaining cooldown without awarding anything", async () => {
        vi.spyOn(Player, "get").mockResolvedValue(new Player("Test", "1"));
        const nextScavengeAt = "2030-01-01T00:01:01.250Z";
        vi.mocked(scavengeForPlayer).mockResolvedValue({ status: "cooldown", remainingMs: 61_000, nextScavengeAt });
        const editReply = vi.fn();
        const followUp = vi.fn();
        await command.execute({
            user: { id: "1" }, client: {}, deferReply: vi.fn(), editReply, followUp,
        } as unknown as ChatInputCommandInteraction);
        expect(editReply).toHaveBeenCalledWith(`You are still recovering from your last search. Try again <t:${Math.ceil(Date.parse(nextScavengeAt) / 1000)}:R>. While you wait, check \`/profile\` or browse items with \`/compendium\`.`);
        expect(followUp).not.toHaveBeenCalled();
    });

    test("omits the skill link when no skill points were earned", () => {
        const player = new Player("Test", "1");
        const progression = player.addExperience(1);
        expect(levelUpMessage("<@1>", progression).components).toHaveLength(0);
    });

    test("explains how to free space when the backpack is full", async () => {
        vi.spyOn(Player, "get").mockResolvedValue(new Player("Test", "1"));
        vi.mocked(scavengeForPlayer).mockResolvedValue({ status: "full", used: 12, capacity: 10 });
        const editReply = vi.fn();
        await command.execute({
            user: { id: "1" }, client: {}, deferReply: vi.fn(), editReply,
        } as unknown as ChatInputCommandInteraction);
        expect(editReply).toHaveBeenCalledWith(expect.stringContaining("12/10"));
        expect(editReply).toHaveBeenCalledWith(expect.stringContaining("/sell"));
    });
});
