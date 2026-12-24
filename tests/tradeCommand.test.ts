import { describe, expect, test, vi } from "vitest";
import type { ButtonInteraction, ChatInputCommandInteraction } from "discord.js";

const mocked = vi.hoisted(() => ({
    trade: {
        id: "52e5e2e8-47d1-445a-8c34-d6422595e675", inviter: "alice", invitee: "bob", status: "active",
        revision: 4, ready_a: true, ready_b: true, confirm_a: false, confirm_b: false,
        expires_at: new Date("2030-01-01"), assets: [],
    },
    confirm: vi.fn(), ready: vi.fn(), create: vi.fn(), list: vi.fn(), inventory: vi.fn(), add: vi.fn(), track: vi.fn(),
}));
vi.mock("../src/game/economy/auctionStorage.js", () => ({ auctionInventory: vi.fn(async () => []) }));
vi.mock("../src/game/economy/tradeStorage.js", () => ({
    TradeError: class TradeError extends Error {},
    getTrade: vi.fn(async () => mocked.trade), confirmTrade: mocked.confirm, setTradeReady: mocked.ready,
    acceptTrade: vi.fn(), addTradeAsset: mocked.add, cancelTrade: vi.fn(), claimTradeAsset: vi.fn(),
    createTrade: mocked.create, listTrades: mocked.list, removeTradeAsset: vi.fn(), tradeInventory: mocked.inventory,
    activeTradeId: vi.fn(async () => mocked.trade.id), trackDiscordTradeMessage: mocked.track,
}));
const identity = vi.hoisted(() => ({ names: vi.fn(async () => new Map<string, string>()) }));
vi.mock("../src/web/anonymousPlayers.js", () => ({ anonymousName: "Anonymous", anonymousNames: identity.names }));
import command, { handleTradeButton, tradeChoices, tradeView } from "../src/bot/commands/trade.js";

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

    test("shared controls remain usable by both participants", async () => {
        const view = await tradeView("alice", mocked.trade.id, 0, true);
        const buttons = view.components[0].toJSON().components;
        expect(buttons.find(button => "label" in button && button.label === "Ready")).toMatchObject({ disabled: false });
        expect(buttons.find(button => "label" in button && button.label === "Confirm trade")).toMatchObject({ disabled: false });
        expect(view.embeds[0].toJSON().fields?.map(field => field.name)).toEqual(["alice's offer", "bob's offer"]);
    });

    test("hides an anonymous player's mention and account ID", async () => {
        identity.names.mockResolvedValueOnce(new Map([["bob", "Shadow"]]));
        const embed = (await tradeView("alice", mocked.trade.id, 0, true)).embeds[0].toJSON();
        expect(embed.description).toContain("Players: <@alice> and **Shadow**");
        expect(embed.fields?.map(field => field.name)).toEqual(["alice's offer", "Shadow's offer"]);
        expect(JSON.stringify(embed)).not.toContain("bob");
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
            user: { id: "alice" }, inGuild: () => false, deferReply: vi.fn(), editReply,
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
        mocked.list.mockResolvedValue({ trades: [{ ...mocked.trade, status: "invited",
            guild_id: "guild", channel_id: "channel", message_id: "message" }], claims: [] });
        const editReply = vi.fn();
        await command.execute({
            user: { id: "bob" }, inGuild: () => false, deferReply: vi.fn(), editReply,
            options: { getSubcommand: () => "list" },
        } as unknown as ChatInputCommandInteraction);
        expect(editReply.mock.calls[0][0].components[0].toJSON().components[0]).toMatchObject({
            label: "Accept alice", custom_id: `trade:${mocked.trade.id}:4:accept:0`,
        });
        expect(editReply.mock.calls[0][0].content).toContain(`/trade?id=${mocked.trade.id}`);
        expect(editReply.mock.calls[0][0].content).toContain("https://discord.com/channels/guild/channel/message");
    });

    test("registers a public server trade view for ongoing updates", async () => {
        const editReply = vi.fn();
        await command.execute({
            user: { id: "alice" }, inGuild: () => true, guildId: "guild", deferReply: vi.fn(), editReply,
            fetchReply: async () => ({ channelId: "channel", id: "message" }),
            options: { getSubcommand: () => "view" },
        } as unknown as ChatInputCommandInteraction);
        expect(mocked.track).toHaveBeenCalledWith(mocked.trade.id, "guild", "channel", "message");
        expect(editReply.mock.calls[0][0].embeds[0].toJSON().fields[0].name).toBe("alice's offer");
    });

    test("autocompletes owned assets beyond the first page, including Vote Crates and money", async () => {
        mocked.inventory.mockResolvedValue([
            ...Array.from({ length: 10 }, (_, index) => ({ kind: "item", name: `Item ${index}`, key: `item-${index}`, quantity: 1 })),
            { kind: "lootbox", name: "Vote Crate · rarity ×1.06", key: "vote-42", quantity: 1 },
        ]);
        expect(await tradeChoices("alice", "add", "vote")).toEqual([{ name: "Vote Crate · rarity ×1.06 · 1 available", value: "lootbox:vote-42" }]);
        expect(await tradeChoices("alice", "add", "money")).toEqual([{ name: "Money", value: "money" }]);
    });

    test("adds the selected owned asset without trade ID or kind options", async () => {
        mocked.inventory.mockResolvedValue([{ kind: "lootbox", key: "vote-42", name: "Vote Crate", quantity: 1 }]);
        await command.execute({
            user: { id: "alice" }, inGuild: () => false, deferReply: vi.fn(), editReply: vi.fn(),
            options: { getSubcommand: () => "add", getString: () => "lootbox:vote-42", getInteger: () => 1 },
        } as unknown as ChatInputCommandInteraction);
        expect(mocked.add).toHaveBeenCalledWith("alice", mocked.trade.id, 4, { kind: "lootbox", key: "vote-42", quantity: 1 });
        const add = command.data.options?.find(option => option.name === "add");
        expect(add && "options" in add ? add.options?.map(option => option.name) : []).toEqual(["asset", "quantity"]);
        expect(command.data.options?.some(option => option.name === "inventory")).toBe(false);
    });
});
