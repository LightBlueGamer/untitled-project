import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MessageFlags, type BaseInteraction, type ButtonInteraction, type ChatInputCommandInteraction } from "discord.js";

const mocks = vi.hoisted(() => ({ get: vi.fn(), buy: vi.fn(), report: vi.fn() }));
vi.mock("../src/core/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
vi.mock("../src/game/economy/botShop.js", async importOriginal => ({
    ...await importOriginal<typeof import("../src/game/economy/botShop.js")>(), getBotShop: mocks.get, buyBotShopItem: mocks.buy,
}));
vi.mock("../src/bot/errorReporting.js", () => ({ describeBotContext: () => "Button shop:buy", reportBotError: mocks.report }));
import Player from "../src/classes/Player.js";
import command from "../src/bot/commands/shop.js";
import { handleGameComponent } from "../src/bot/gameComponents.js";
import interactionEvent from "../src/bot/events/interactionCreate.js";
import { BotShopError } from "../src/game/economy/botShop.js";
import { items } from "../src/resources/items.js";

const refresh = new Date("2026-12-31T12:00:00Z");
const item = (key: string, quantity: number, price = 250) => ({
    key, name: items[key].name, description: "A test item.", rarity: "Common", category: "Material", basePrice: 10, price, quantity,
});
const shop = (...stock: ReturnType<typeof item>[]) => ({ generation: "7", nextRefreshAt: refresh, items: stock, resaleItems: [] });

beforeEach(() => {
    vi.stubEnv("WEBSITE_URL", "https://game.example/");
    vi.spyOn(Player, "findById").mockResolvedValue({ balance: 1_300 } as Player);
});
afterEach(() => { vi.resetAllMocks(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

type View = { content: string; embeds: { toJSON(): { title: string; description: string } }[]; components: { toJSON(): { components: Record<string, unknown>[] } }[] };
const rows = (view: View) => view.components.map(row => row.toJSON().components);

async function use(customId: string, value?: string) {
    const interaction = {
        user: { id: "123" }, customId, values: value ? [value] : undefined, isStringSelectMenu: () => value !== undefined, replied: false, deferred: false,
        deferUpdate: vi.fn(async () => { interaction.deferred = true; }), update: vi.fn(async () => { interaction.replied = true; }),
        editReply: vi.fn(), reply: vi.fn(),
    };
    await handleGameComponent(interaction as unknown as ButtonInteraction);
    return interaction;
}

describe("shop command", () => {
    test("privately lists the stock and offers only items that are left", async () => {
        mocks.get.mockResolvedValue(shop(item("iron_ore", 0), item("wild_berries", 12)));
        const deferReply = vi.fn();
        const editReply = vi.fn();
        await command.execute({ user: { id: "123" }, deferReply, editReply } as unknown as ChatInputCommandInteraction);
        expect(deferReply).toHaveBeenCalledWith({ flags: [MessageFlags.Ephemeral] });
        const view = editReply.mock.calls[0][0] as View;
        expect(view.embeds[0].toJSON().description).toBe(
            `Restocks <t:${refresh.getTime() / 1000}:R> · Your wallet: $1,300\n\n`
            + `**${items.wild_berries.name}** · Common · $250 · 12 left\n**${items.iron_ore.name}** · Common · $250 · sold out`);
        expect(rows(view)[0][0].options).toEqual([{ label: items.wild_berries.name, value: "wild_berries", description: "$250 · 12 left" }]);
    });

    test("fits a full shop in Discord's limits", async () => {
        const keys = Object.keys(items);
        mocks.get.mockResolvedValue(shop(...keys.map(key => item(key, 2_147_483_647, 999_999_999))));
        const view = (await use("shop:list")).editReply.mock.calls[0][0] as View;
        expect(view.embeds[0].toJSON().description.length).toBeLessThanOrEqual(4096);
        expect(rows(view)[0][0].options).toHaveLength(Math.min(25, keys.length));
        for (const key of keys) {
            const detail = (await use("shop:item", key)).editReply.mock.calls[0][0] as View;
            expect(rows(detail)[0][0].custom_id).toBe(`shop:buy:7:999999999:1:${key}`);
        }
    });

    test("shows an item with the total on each button and disables what costs too much", async () => {
        mocks.get.mockResolvedValue(shop(item("wild_berries", 12)));
        const view = (await use("shop:item", "wild_berries")).editReply.mock.calls[0][0] as View;
        expect(rows(view)[0].slice(0, 3).map(button => [button.label, button.disabled])).toEqual([
            ["Buy 1 · $250", false], ["Buy 5 · $1,250", false], ["Buy 10 · $2,500", true],
        ]);
        mocks.get.mockResolvedValue(shop(item("wild_berries", 3)));
        const scarce = (await use("shop:item", "wild_berries")).editReply.mock.calls[0][0] as View;
        expect(rows(scarce)[0].map(button => button.label)).toEqual(["Buy 1 · $250", "Back", "Open the Store"]);
    });

    test("buys at the displayed price and removes the buttons first", async () => {
        mocks.get.mockResolvedValue(shop(item("wild_berries", 7)));
        const press = await use("shop:buy:7:250:5:wild_berries");
        expect(press.update).toHaveBeenCalledWith({ components: [] });
        expect(press.update.mock.invocationCallOrder[0]).toBeLessThan(mocks.buy.mock.invocationCallOrder[0]);
        expect(mocks.buy).toHaveBeenCalledExactlyOnceWith("123", "wild_berries", 5, "7", 250);
        expect(press.editReply.mock.calls[0][0].content).toBe(`You bought **5 × ${items.wild_berries.name}** for $1,250.`);
    });

    test("explains a refused purchase and shows the current price", async () => {
        mocks.get.mockResolvedValue(shop(item("wild_berries", 7, 300)));
        mocks.buy.mockRejectedValue(new BotShopError("The item price has changed. Refresh and check the new price.", 409));
        const view = (await use("shop:buy:7:250:1:wild_berries")).editReply.mock.calls[0][0] as View;
        expect(view.content).toContain("price has changed");
        expect(rows(view)[0][0].label).toBe("Buy 1 · $300");
    });

    test("returns to the list when an item sells out", async () => {
        mocks.get.mockResolvedValue(shop(item("wild_berries", 0)));
        const view = (await use("shop:item", "wild_berries")).editReply.mock.calls[0][0] as View;
        expect(view.content).toBe("That item is no longer in stock.");
        expect(view.embeds[0].toJSON().title).toBe("Bot Shop");
    });

    test.each(["shop:buy:7:250:3:wild_berries", "shop:buy:7:0:1:wild_berries", "shop:other"])("rejects the control %s", async customId => {
        expect((await use(customId)).reply).toHaveBeenCalledWith(expect.objectContaining({ flags: [MessageFlags.Ephemeral] }));
        expect(mocks.buy).not.toHaveBeenCalled();
    });

    test("reports an unexpected failure without claiming that nothing was bought", async () => {
        mocks.buy.mockRejectedValue(new Error("connection lost"));
        const press = await use("shop:buy:7:250:1:wild_berries");
        expect(mocks.report).toHaveBeenCalledOnce();
        expect(press.editReply).toHaveBeenCalledWith({ content: expect.stringContaining("may have gone through"), embeds: [], components: [] });
    });

    test.each(["shop:item", "base:plant:1"])("routes the menu %s to its handler", async customId => {
        vi.spyOn(Player, "get").mockResolvedValue({} as Player);
        const emit = vi.fn();
        const no = () => false;
        const interaction = {
            user: { id: "123", bot: false }, client: { emit }, customId, isChatInputCommand: no, isAutocomplete: no,
            isContextMenuCommand: no, isButton: no, isStringSelectMenu: () => true,
        };
        await interactionEvent.execute(interaction as unknown as BaseInteraction);
        expect(emit).toHaveBeenCalledExactlyOnceWith("selectMenuInteraction", interaction);
    });
});
