import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MessageFlags, type ChatInputCommandInteraction } from "discord.js";

const mocks = vi.hoisted(() => ({ getBase: vi.fn() }));
vi.mock("../src/core/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
vi.mock("../src/game/base/baseStorage.js", async importOriginal => ({
    ...await importOriginal<typeof import("../src/game/base/baseStorage.js")>(), getBase: mocks.getBase,
}));
import command from "../src/bot/commands/base.js";
import { BaseError } from "../src/game/base/baseStorage.js";

const now = "2026-12-29T12:00:00.000Z";
const later = "2026-12-29T13:00:00.000Z";
const laterTag = `<t:${new Date(later).getTime() / 1000}:R>`;
const emptyBase = {
    serverNow: now, limits: { items: 50, money: 50_000, companions: 5 }, buildings: [],
    breeding: { eggs: [] }, farm: { feed: 0, fields: [] }, base: { money: 0, items: [], companions: [] },
};

beforeEach(() => { vi.stubEnv("WEBSITE_URL", "https://game.example/"); });
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); });

async function run() {
    const deferReply = vi.fn();
    const editReply = vi.fn();
    await command.execute({ user: { id: "123" }, deferReply, editReply } as unknown as ChatInputCommandInteraction);
    expect(deferReply).toHaveBeenCalledWith({ flags: [MessageFlags.Ephemeral] });
    return editReply.mock.calls[0][0];
}
const values = (reply: { embeds: { toJSON(): { fields?: { value: string }[] } }[] }) => reply.embeds[0].toJSON().fields!.map(field => field.value);

describe("base command", () => {
    test("privately shows timers and storage", async () => {
        mocks.getBase.mockResolvedValue({
            ...emptyBase,
            buildings: [
                { slot: 1, kind: "hatchery", readyAt: now, complete: true }, { slot: 2, kind: "farm", readyAt: later, complete: false },
            ],
            breeding: { eggs: [{ id: "1", name: "Coinling Egg", readyAt: now }, { id: "2", name: "Mothscribe Egg", readyAt: later }] },
            farm: { feed: 3, fields: [
                { field: 1, name: "Rare Seed", readyAt: now, ready: true }, { field: 2, name: "Epic Seed", readyAt: later, ready: false },
            ] },
            base: { money: 12_500, items: [{ quantity: 4 }, { quantity: 6 }], companions: [{}, {}] },
        });
        const reply = await run();
        expect(mocks.getBase).toHaveBeenCalledWith("123");
        expect(values(reply)).toEqual([
            `**Coinling Egg** is ready, but your base has no companion space\nMothscribe Egg hatches ${laterTag}`,
            `**Rare Seed** is ready to harvest\nEpic Seed is ready ${laterTag}`,
            `Hatchery\nFarm finishes ${laterTag}`,
            "Money: $12,500 / $50,000\nItems: 10 / 50\nCompanions: 2 / 5\nCompanion Feed: 3",
        ]);
        expect(reply.components[0].toJSON().components[0].url).toBe("https://game.example/profile?tab=base");
    });

    test("suggests what to build in an empty base", async () => {
        mocks.getBase.mockResolvedValue(emptyBase);
        expect(values(await run()).slice(0, 3)).toEqual([
            "Build a Hatchery to breed companions.", "Build a Farm to grow Companion Feed.", "Nothing built yet.",
        ]);
    });

    test("explains how to start for someone who has not played", async () => {
        mocks.getBase.mockRejectedValue(new BaseError("Player not found.", 404));
        expect(await run()).toContain("/profile");
    });

    test("passes other failures on to be reported", async () => {
        mocks.getBase.mockRejectedValue(new Error("database down"));
        await expect(run()).rejects.toThrow("database down");
    });
});
