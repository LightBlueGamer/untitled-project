import { afterEach, describe, expect, test, vi } from "vitest";
import type { AutocompleteInteraction, ChatInputCommandInteraction } from "discord.js";

vi.mock("../src/core/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
vi.mock("../src/game/items/lootboxStorage.js", () => ({
    getLootboxInventory: vi.fn(),
    openLootbox: vi.fn(),
    useLootboxBoost: vi.fn(),
}));
const diagnostics = vi.hoisted(() => ({ debugLog: vi.fn() }));
vi.mock("../src/web/debugSettings.js", () => diagnostics);

import Player from "../src/classes/Player.js";
import { getLootboxInventory, openLootbox, useLootboxBoost } from "../src/game/items/lootboxStorage.js";
import command from "../src/bot/commands/lootbox.js";
import autocomplete from "../src/bot/events/autoCompleteInteraction.js";
import { Rarity } from "../src/resources/rarities.js";
import * as companionImages from "../src/bot/companionImages.js";

afterEach(() => {
    vi.restoreAllMocks();
    diagnostics.debugLog.mockClear();
    delete process.env.WEBSITE_URL;
});

describe("lootbox command", () => {
    test("suggests how to earn lootboxes when the inventory is empty", async () => {
        vi.spyOn(Player, "get").mockResolvedValue(new Player("Test", "1"));
        vi.mocked(getLootboxInventory).mockResolvedValue({ boxes: [], boosts: [] });
        const editReply = vi.fn();
        await command.execute({
            user: { id: "1" }, client: {}, deferReply: vi.fn(), editReply,
            options: { getSubcommand: () => "list" },
        } as unknown as ChatInputCommandInteraction);
        expect(editReply).toHaveBeenCalledWith(expect.stringContaining("Lootboxes can come from rewarded messages, prestige, and voting."));
        expect(editReply).toHaveBeenCalledWith(expect.stringContaining("`/vote`"));
    });

    test("reports a saved reward when inventory is full", async () => {
        vi.spyOn(Player, "get").mockResolvedValue(new Player("Test", "1"));
        vi.mocked(openLootbox).mockResolvedValue({
            status: "full", kind: "lootbox", rarity: Rarity.Rare, previouslyPending: false, reward: { type: "item", key: "wild_berries" },
        });
        const editReply = vi.fn();
        await command.execute({
            user: { id: "1" }, client: {}, deferReply: vi.fn(), editReply,
            options: { getSubcommand: () => "open", getString: () => "4" },
        } as unknown as ChatInputCommandInteraction);
        expect(editReply).toHaveBeenCalledWith(expect.stringContaining("item reward is saved"));
        expect(diagnostics.debugLog).toHaveBeenCalledWith("lootboxes", undefined,
            expect.stringMatching(/Rare lootbox #4: item .*wild_berries.*reward saved, backpack full/),
            expect.objectContaining({ userId: "1" }));
    });

    test("links to item rewards and describes activated boosts", async () => {
        process.env.WEBSITE_URL = "https://game.example";
        vi.spyOn(Player, "get").mockResolvedValue(new Player("Test", "1"));
        vi.mocked(openLootbox).mockResolvedValue({ status: "opened", kind: "lootbox", rarity: Rarity.Rare, previouslyPending: true, reward: { type: "item", key: "wild_berries" } });
        const editReply = vi.fn();
        const base = { user: { id: "1" }, client: {}, deferReply: vi.fn(), editReply };
        await command.execute({
            ...base, options: { getSubcommand: () => "open", getString: () => "4" },
        } as unknown as ChatInputCommandInteraction);
        expect(editReply).toHaveBeenCalledWith(expect.stringContaining("https://game.example/item?key=wild_berries"));
        expect(diagnostics.debugLog).toHaveBeenCalledWith("lootboxes", undefined,
            expect.stringContaining("reward awarded (previously saved reward)"), expect.any(Object));
        vi.mocked(useLootboxBoost).mockResolvedValue({
            id: "5", bonus_type: "lootboxFind", multiplier: 1.2, duration_minutes: 30,
        });
        await command.execute({
            ...base, options: { getSubcommand: () => "boost", getString: () => "5" },
        } as unknown as ChatInputCommandInteraction);
        expect(editReply).toHaveBeenLastCalledWith(expect.stringContaining("for 30 minutes"));
        vi.mocked(useLootboxBoost).mockResolvedValue({
            id: "5", bonus_type: "lootboxFind", multiplier: 1.24, duration_minutes: 37.5,
        });
        await command.execute({
            ...base, options: { getSubcommand: () => "boost", getString: () => "5" },
        } as unknown as ChatInputCommandInteraction);
        expect(editReply).toHaveBeenLastCalledWith(expect.stringContaining("×1.24** for 37.5 minutes"));
    });

    test.each([
        [{ type: "companion" as const, key: "mossprout" }, "companion Mossprout"],
        [{ type: "companion" as const, key: "mossprout~gold" }, "companion Gold Mossprout"],
        [{ type: "boost" as const, bonus: "lootboxFind" as const, multiplier: 1.2, durationMinutes: 30 }, "boost item and companion lootbox reward odds x1.20 for 30 minutes"],
    ])("logs an opened lootbox reward", async (reward, description) => {
        vi.spyOn(Player, "get").mockResolvedValue(new Player("Test", "1"));
        vi.mocked(openLootbox).mockResolvedValue({ status: "opened", kind: "lootbox", rarity: Rarity.Rare, previouslyPending: false, reward });
        await command.execute({
            user: { id: "1", username: "Alice" }, guild: { name: "Guild" }, channel: { name: "general" },
            channelId: "channel", client: {}, deferReply: vi.fn(), editReply: vi.fn(),
            options: { getSubcommand: () => "open", getString: () => "4" },
        } as unknown as ChatInputCommandInteraction);
        expect(diagnostics.debugLog).toHaveBeenCalledWith("lootboxes", "channel",
            expect.stringContaining(description),
            { userId: "1", username: "Alice", guild: "Guild", channel: "general" });
    });

    test("does not log a missing lootbox", async () => {
        vi.spyOn(Player, "get").mockResolvedValue(new Player("Test", "1"));
        vi.mocked(openLootbox).mockResolvedValue({ status: "missing" });
        await command.execute({
            user: { id: "1" }, client: {}, deferReply: vi.fn(), editReply: vi.fn(),
            options: { getSubcommand: () => "open", getString: () => "4" },
        } as unknown as ChatInputCommandInteraction);
        expect(diagnostics.debugLog).not.toHaveBeenCalled();
    });

    test("uses the awarded companion's gender for its image", async () => {
        vi.spyOn(Player, "get").mockResolvedValue(new Player("Test", "1"));
        vi.mocked(openLootbox).mockResolvedValue({
            status: "opened", kind: "lootbox", rarity: Rarity.Rare, previouslyPending: false,
            reward: { type: "companion", key: "dewkip" }, companionGender: "M",
        });
        const image = vi.spyOn(companionImages, "companionImageFiles").mockResolvedValue([]);
        await command.execute({
            user: { id: "1" }, client: {}, deferReply: vi.fn(), editReply: vi.fn(),
            options: { getSubcommand: () => "open", getString: () => "4" },
        } as unknown as ChatInputCommandInteraction);
        expect(image).toHaveBeenCalledWith("dewkip", "M");
    });

    test("autocomplete suggests the user's matching boxes", async () => {
        vi.mocked(getLootboxInventory).mockResolvedValue({
            boxes: [{ id: "12", kind: "lootbox", rarity: Rarity.Rare, pending_reward: null }],
            boosts: [],
        });
        const respond = vi.fn();
        await autocomplete.execute({
            commandName: "lootbox", user: { id: "1" }, respond,
            options: { getSubcommand: () => "open", getFocused: () => "rare" },
        } as unknown as AutocompleteInteraction);
        expect(respond).toHaveBeenCalledWith([{ name: "Rare lootbox #12", value: "12" }]);
    });

    test("Vote Crates are listed, suggested and opened as lootboxes without IDs or streaks", async () => {
        vi.spyOn(Player, "get").mockResolvedValue(new Player("Test", "1"));
        vi.mocked(getLootboxInventory).mockResolvedValue({
            boxes: [
                { id: "12", kind: "lootbox", rarity: Rarity.Rare, pending_reward: null },
                { id: "vote-3", kind: "vote", rarity: Rarity.Rare, pending_reward: null },
            ],
            boosts: [],
        });
        const editReply = vi.fn();
        await command.execute({
            user: { id: "1" }, client: {}, deferReply: vi.fn(), editReply,
            options: { getSubcommand: () => "list" },
        } as unknown as ChatInputCommandInteraction);
        expect(editReply).toHaveBeenCalledWith(expect.stringContaining("**Lootboxes (2)**\n#12: Rare\nVote Crate\n"));

        const respond = vi.fn();
        await autocomplete.execute({
            commandName: "lootbox", user: { id: "1" }, respond,
            options: { getSubcommand: () => "open", getFocused: () => "vote" },
        } as unknown as AutocompleteInteraction);
        expect(respond).toHaveBeenCalledWith([{ name: "Vote Crate", value: "vote-3" }]);

        vi.mocked(openLootbox).mockResolvedValue({
            status: "full", kind: "vote", rarity: Rarity.Rare, previouslyPending: false, reward: { type: "item", key: "wild_berries" },
        });
        await command.execute({
            user: { id: "1" }, client: {}, deferReply: vi.fn(), editReply,
            options: { getSubcommand: () => "open", getString: () => "vote-3" },
        } as unknown as ChatInputCommandInteraction);
        expect(openLootbox).toHaveBeenCalledWith("1", "vote-3");
        expect(editReply).toHaveBeenLastCalledWith(expect.stringContaining("This Vote Crate's item reward is saved"));
        expect(diagnostics.debugLog).toHaveBeenCalledWith("lootboxes", undefined, expect.stringMatching(/^Vote Crate #vote-3:/), expect.anything());
    });
});
