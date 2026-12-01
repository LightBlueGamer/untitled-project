import { describe, expect, test, vi } from "vitest";
import type { ButtonInteraction, ChatInputCommandInteraction } from "discord.js";

const mocked = vi.hoisted(() => ({
    trade: {
        id: "52e5e2e8-47d1-445a-8c34-d6422595e675", inviter: "alice", invitee: "bob", status: "active",
        revision: 4, ready_a: true, ready_b: true, confirm_a: false, confirm_b: false,
        expires_at: new Date("2030-01-01"), assets: [],
    },
    confirm: vi.fn(), ready: vi.fn(), create: vi.fn(), list: vi.fn(), inventory: vi.fn(),
}));
vi.mock("../src/auctionStorage.js", () => ({ auctionInventory: vi.fn(async () => []) }));
vi.mock("../src/tradeStorage.js", () => ({
    TradeError: class TradeError extends Error {},
    getTrade: vi.fn(async () => mocked.trade), confirmTrade: mocked.confirm, setTradeReady: mocked.ready,
    acceptTrade: vi.fn(), addTradeAsset: vi.fn(), cancelTrade: vi.fn(), claimTradeAsset: vi.fn(),
    createTrade: mocked.create, listTrades: mocked.list, removeTradeAsset: vi.fn(), tradeInventory: mocked.inventory,
}));
import command, { handleTradeButton, tradeView } from "../src/bot/commands/trade.js";

describe("Discord trades", () => {
    test("shows confirm only after both players are ready", async () => {
        const view = await tradeView("alice", mocked.trade.id);
        const buttons = view.components[0].toJSON().components;
        expect(buttons.some(button => "label" in button && button.label === "Confirm trade")).toBe(true);
        mocked.trade.ready_b = false;
        const waiting = await tradeView("alice", mocked.trade.id);
        expect(waiting.components[0].toJSON().components.some(button => "label" in button && button.label === "Confirm trade")).toBe(false);
        mocked.trade.ready_b = true;
    });

    test("passes the displayed revision and clicking player to confirmation", async () => {
        const interaction = {
            customId: `trade:${mocked.trade.id}:4:confirm:0`, user: { id: "bob" },
            deferReply: vi.fn(), editReply: vi.fn(),
        } as unknown as ButtonInteraction;
        await handleTradeButton(interaction);
        expect(mocked.confirm).toHaveBeenCalledWith("bob", mocked.trade.id, 4);
        expect(interaction.editReply).toHaveBeenCalledOnce();
    });

    test("sends a pending invitation with an accept button instead of opening the trade", async () => {
        mocked.create.mockResolvedValue(mocked.trade.id);
        const editReply = vi.fn();
        await command.execute({
            user: { id: "alice" }, deferReply: vi.fn(), editReply,
            options: { getSubcommand: () => "invite", getUser: () => ({ id: "bob", bot: false }) },
        } as unknown as ChatInputCommandInteraction);
        const message = editReply.mock.calls[0][0];
        expect(message.embeds).toBeUndefined();
        expect(message.content).toContain("pending");
        expect(message.components[0].toJSON().components[0]).toMatchObject({
            label: "Accept invitation", custom_id: `trade:${mocked.trade.id}:0:accept:0`,
        });
    });

    test("lists incoming invitations with accept controls", async () => {
        mocked.list.mockResolvedValue({ trades: [{ ...mocked.trade, status: "invited" }], claims: [] });
        const editReply = vi.fn();
        await command.execute({
            user: { id: "bob" }, deferReply: vi.fn(), editReply,
            options: { getSubcommand: () => "list" },
        } as unknown as ChatInputCommandInteraction);
        expect(editReply.mock.calls[0][0].components[0].toJSON().components[0]).toMatchObject({
            label: "Accept alice", custom_id: `trade:${mocked.trade.id}:4:accept:0`,
        });
    });

    test("can find Vote Crate identifiers beyond the first inventory page", async () => {
        mocked.inventory.mockResolvedValue([
            ...Array.from({ length: 10 }, (_, index) => ({ kind: "item", name: `Item ${index}`, key: `item-${index}`, quantity: 1 })),
            { kind: "lootbox", name: "Vote Crate · rarity ×1.06", key: "vote-42", quantity: 1 },
        ]);
        const editReply = vi.fn();
        await command.execute({
            user: { id: "alice" }, deferReply: vi.fn(), editReply,
            options: { getSubcommand: () => "inventory", getInteger: () => 2 },
        } as unknown as ChatInputCommandInteraction);
        expect(editReply).toHaveBeenCalledWith(expect.stringContaining("vote-42"));
    });
});
