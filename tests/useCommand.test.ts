import { afterEach, expect, test, vi } from "vitest";
import type { ChatInputCommandInteraction } from "discord.js";

vi.mock("../src/core/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
vi.mock("../src/game/items/itemStorage.js", () => ({ consumePlayerItem: vi.fn() }));

import Player from "../src/classes/Player.js";
import { consumePlayerItem } from "../src/game/items/itemStorage.js";
import command from "../src/bot/commands/use.js";

afterEach(() => {
    vi.restoreAllMocks();
});

test("reports the activated consumable's improved bonus and duration", async () => {
    vi.spyOn(Player, "get").mockResolvedValue(new Player("Test", "1"));
    vi.mocked(consumePlayerItem).mockResolvedValue({
        status: "used", bonus: { type: "extraFindChance", multiplier: 0.036, durationMinutes: 31.25 },
    });

    const editReply = vi.fn();
    await command.execute({
        user: { id: "1" }, client: {}, deferReply: vi.fn(), editReply,
        options: { getString: () => "potato" },
    } as unknown as ChatInputCommandInteraction);
    expect(editReply).toHaveBeenCalledWith("Used **Potato**: 3.6% chance of an extra item for 31.25 minutes.");
});

test("reports XP gained and level-ups from an XP item", async () => {
    const player = new Player("Test", "1");
    vi.spyOn(Player, "get").mockResolvedValue(player);
    vi.mocked(consumePlayerItem).mockResolvedValue({
        status: "xp", experienceAwarded: 125,
        progression: { player, previousLevel: 1, currentLevel: 2, levelsGained: 1, skillPointsGained: 1, didLevelUp: true },
    });
    const editReply = vi.fn();
    await command.execute({
        user: { id: "1" }, client: {}, deferReply: vi.fn(), editReply,
        options: { getString: () => "flat_xp_tome_common" },
    } as unknown as ChatInputCommandInteraction);
    expect(editReply).toHaveBeenCalledWith("Used **Common XP Tome**: gained 125 XP. You reached level 2 and gained 1 skill point.");
});

test("suggests where to find or learn about an unowned item", async () => {
    vi.spyOn(Player, "get").mockResolvedValue(new Player("Test", "1"));
    vi.mocked(consumePlayerItem).mockResolvedValue("unowned");
    const editReply = vi.fn();
    await command.execute({
        user: { id: "1" }, client: {}, deferReply: vi.fn(), editReply,
        options: { getString: () => "wild_berries" },
    } as unknown as ChatInputCommandInteraction);
    expect(editReply).toHaveBeenCalledWith(expect.stringContaining("`/scavenge`"));
    expect(editReply).toHaveBeenCalledWith(expect.stringContaining("`/compendium`"));
});
