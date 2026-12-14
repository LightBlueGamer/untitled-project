import { describe, expect, test, vi } from "vitest";
import type { ChatInputCommandInteraction } from "discord.js";

vi.mock("../src/core/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
vi.mock("../src/game/items/itemStorage.js", () => ({ sellPlayerItem: vi.fn() }));

import Player from "../src/classes/Player.js";
import { sellPlayerItem } from "../src/game/items/itemStorage.js";
import { items } from "../src/resources/items.js";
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

    test("requires a button confirmation before selling a tool", async () => {
        vi.spyOn(Player, "get").mockResolvedValue(new Player("Test", "1"));
        vi.mocked(sellPlayerItem).mockResolvedValueOnce({ status: "confirmation-required" })
            .mockResolvedValueOnce({ status: "sold", item: items.iron_pick, amount: 1, proceeds: 50, unequipped: false });
        const editReply = vi.fn();
        const deferUpdate = vi.fn();
        const awaitMessageComponent = vi.fn().mockResolvedValue({
            user: { id: "1" }, customId: "sell:confirm", deferUpdate,
        });
        const fetchReply = vi.fn().mockResolvedValue({ awaitMessageComponent });
        await command.execute({
            user: { id: "1" }, client: {}, deferReply: vi.fn(), editReply, fetchReply,
            options: { getString: () => "iron_pick", getInteger: () => 1 },
        } as unknown as ChatInputCommandInteraction);
        expect(awaitMessageComponent).toHaveBeenCalledOnce();
        expect(deferUpdate).toHaveBeenCalledOnce();
        expect(sellPlayerItem).toHaveBeenNthCalledWith(1, "1", "iron_pick", 1);
        expect(sellPlayerItem).toHaveBeenNthCalledWith(2, "1", "iron_pick", 1, undefined, true);
        expect(editReply).toHaveBeenLastCalledWith(expect.stringContaining("Sold 1 × **Iron Pick**"));
        vi.restoreAllMocks();
    });
});
