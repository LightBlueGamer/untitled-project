import { describe, expect, test, vi } from "vitest";
import type { ChatInputCommandInteraction } from "discord.js";

vi.mock("../src/core/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
vi.mock("../src/game/items/itemStorage.js", () => ({ sellPlayerItem: vi.fn() }));

import Player from "../src/classes/Player.js";
import { sellPlayerItem } from "../src/game/items/itemStorage.js";
import command from "../src/bot/commands/sell.js";

describe("sell command recipe protection", () => {
    test("explains why a pinned ingredient cannot be sold", async () => {
        vi.spyOn(Player, "get").mockResolvedValue(new Player("Test", "1"));
        vi.mocked(sellPlayerItem).mockResolvedValue({ status: "protected" });
        const editReply = vi.fn();
        await command.execute({
            user: { id: "1" }, client: {}, deferReply: vi.fn(), editReply,
            options: { getString: () => "fieldstone", getInteger: () => 1 },
        } as unknown as ChatInputCommandInteraction);
        expect(editReply).toHaveBeenCalledWith(expect.stringContaining("ingredient in a pinned recipe"));
        vi.restoreAllMocks();
    });
});
