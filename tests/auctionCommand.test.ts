import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MessageFlags, type ButtonInteraction, type ChatInputCommandInteraction } from "discord.js";

const mocks = vi.hoisted(() => ({ list: vi.fn(), mine: vi.fn(), hidden: vi.fn() }));
vi.mock("../src/core/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
vi.mock("../src/game/economy/auctionStorage.js", async importOriginal => ({
    ...await importOriginal<typeof import("../src/game/economy/auctionStorage.js")>(),
    listAuctions: mocks.list, playerAuctions: mocks.mine,
}));
vi.mock("../src/web/anonymousPlayers.js", () => ({ anonymousNames: mocks.hidden }));
import command, { handleAuctionButton } from "../src/bot/commands/auction.js";

const endsAt = new Date("2026-12-30T12:00:00Z");
const auction = (id: number, overrides: Record<string, unknown> = {}) => ({
    id: String(id), seller_id: "500", seller_name: "Seller", title: `Listing ${id}`, description: "",
    asset: { kind: "item", key: "wild_berries", name: "Wild Berries", quantity: 2 },
    starting_price: "1000", high_bid: null, high_bidder: null, ends_at: endsAt, ...overrides,
});
const auctions = (count: number) => Array.from({ length: count }, (_, index) => auction(index + 1));

beforeEach(() => {
    vi.stubEnv("WEBSITE_URL", "https://game.example/");
    mocks.hidden.mockResolvedValue(new Map());
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); });

async function run(subcommand: string) {
    const deferReply = vi.fn();
    const editReply = vi.fn();
    await command.execute({ user: { id: "123" }, options: { getSubcommand: () => subcommand }, deferReply, editReply } as unknown as ChatInputCommandInteraction);
    return { deferReply, embed: editReply.mock.calls[0][0].embeds[0].toJSON(), buttons: editReply.mock.calls[0][0].components[0].toJSON().components };
}

async function press(customId: string, userId = "123") {
    const interaction = { user: { id: userId }, customId, reply: vi.fn(), deferUpdate: vi.fn(), editReply: vi.fn() };
    await handleAuctionButton(interaction as unknown as ButtonInteraction);
    return interaction;
}

describe("auction browse", () => {
    test("shows five listings with prices, end times and links", async () => {
        mocks.list.mockResolvedValue([auction(1, { high_bid: "2000" }), ...auctions(6).slice(1)]);
        const { deferReply, embed, buttons } = await run("browse");
        expect(deferReply).toHaveBeenCalledWith();
        expect(mocks.list).toHaveBeenCalledWith(0, 5);
        expect(embed.fields).toHaveLength(5);
        expect(embed.fields[0]).toMatchObject({
            name: "#1 · Listing 1",
            value: "Wild Berries ×2 · from Seller\nHighest bid $2,000 · next bid from $2,100\n"
                + `Ends <t:${endsAt.getTime() / 1000}:R> · [View and bid](https://game.example/auction?id=1)`,
        });
        expect(embed.fields[1].value).toContain("Starts at $1,000, no bids · next bid from $1,000");
        expect(buttons.map((button: { disabled?: boolean }) => Boolean(button.disabled))).toEqual([true, false, false]);
        expect(buttons[2].url).toBe("https://game.example/store");
    });

    test("hides anonymous sellers and neutralizes player-written formatting", async () => {
        mocks.list.mockResolvedValue([auction(1, { title: "**@everyone** [x](https://bad.example)", seller_name: "500" })]);
        mocks.hidden.mockResolvedValue(new Map([["500", "Anonymous"]]));
        const { embed } = await run("browse");
        expect(embed.fields[0].name).not.toContain("@everyone");
        expect(embed.fields[0].name).toContain("\\*\\*");
        expect(embed.fields[0].name).toContain("\\[x]");
        expect(embed.fields[0].value).toContain("from Anonymous");
    });

    test("fits the longest title in Discord's limits", async () => {
        mocks.list.mockResolvedValue([auction(1, { title: "*".repeat(80), high_bid: "1000000000" })]);
        expect((await run("browse")).embed.fields[0].name.length).toBeLessThanOrEqual(256);
    });

    test("says when there are no auctions", async () => {
        mocks.list.mockResolvedValue([]);
        const { embed, buttons } = await run("browse");
        expect(embed.description).toBe("There are no auctions right now.");
        expect(buttons.slice(0, 2).every((button: { disabled?: boolean }) => button.disabled)).toBe(true);
    });

    test("turns pages and returns to the start when a page has emptied", async () => {
        mocks.list.mockResolvedValueOnce(auctions(3));
        const next = await press("auction:123:0:next");
        expect(mocks.list).toHaveBeenLastCalledWith(1, 5);
        expect(next.editReply.mock.calls[0][0].embeds[0].toJSON().description).toBe("Page 2");

        mocks.list.mockResolvedValueOnce([]).mockResolvedValueOnce(auctions(2));
        const emptied = await press("auction:123:3:next");
        expect(emptied.editReply.mock.calls[0][0].embeds[0].toJSON().description).toBe("Page 1");
    });

    test.each([["auction:123:0:next", "999"], ["auction:123:x:next", "123"]])("rejects button %s from %s", async (customId, userId) => {
        const interaction = await press(customId, userId);
        expect(interaction.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: [MessageFlags.Ephemeral] }));
        expect(mocks.list).not.toHaveBeenCalled();
    });
});

describe("auction mine", () => {
    test("privately shows winning and lost bids, listings and claims", async () => {
        mocks.mine.mockResolvedValue({
            bids: [auction(1, { high_bid: "2000", high_bidder: "123" }), auction(2, { high_bid: "3000", high_bidder: "900" })],
            listings: auctions(7), claims: 1,
        });
        const { deferReply, embed } = await run("mine");
        expect(deferReply).toHaveBeenCalledWith({ flags: [MessageFlags.Ephemeral] });
        expect(embed.description).toBe("You have **1** asset to claim in the Auction House.");
        expect(embed.fields[0].value).toContain("Winning at $2,000");
        expect(embed.fields[0].value).toContain("**Outbid** · next bid from $3,150");
        expect(embed.fields[1].value).toContain("…and 2 more");
        expect(embed.fields[1].value.length).toBeLessThanOrEqual(1024);
    });

    test("explains empty sections", async () => {
        mocks.mine.mockResolvedValue({ bids: [], listings: [], claims: 0 });
        const { embed } = await run("mine");
        expect(embed.description).toBeUndefined();
        expect(embed.fields.map((field: { value: string }) => field.value))
            .toEqual(["You have no bids on active auctions.", "You have no active listings."]);
    });
});
