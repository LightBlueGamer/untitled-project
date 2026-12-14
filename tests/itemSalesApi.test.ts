import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const mocks = vi.hoisted(() => ({ session: null as { id: string } | null, sell: vi.fn(), sellBatch: vi.fn(), consume: vi.fn(),
    getAutoSell: vi.fn(), setAutoSell: vi.fn(), getProtection: vi.fn(), setProtection: vi.fn(),
    scavenge: vi.fn(), scavengeState: vi.fn() }));
vi.mock("../src/web/auth.js", () => ({ loadSession: async () => mocks.session }));
vi.mock("../src/core/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
vi.mock("../src/game/items/itemStorage.js", async importOriginal => ({
    ...await importOriginal<typeof import("../src/game/items/itemStorage.js")>(),
    sellPlayerItem: mocks.sell,
    sellPlayerItems: mocks.sellBatch,
    consumePlayerItem: mocks.consume,
    getAutoSellSetting: mocks.getAutoSell,
    setAutoSellSetting: mocks.setAutoSell,
    getSaleProtections: mocks.getProtection,
    setSaleProtection: mocks.setProtection,
    scavengeForPlayer: mocks.scavenge,
    getPlayerScavengeState: mocks.scavengeState,
}));

import router from "../src/api/routes/items.js";
import { items } from "../src/resources/items.js";

let server: Server;
let url: string;

beforeAll(async () => {
    const app = express();
    app.use("/api/items", router);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    url = `http://127.0.0.1:${address.port}/api/items/sell`;
});

afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

beforeEach(() => {
    mocks.session = { id: "owner" };
    mocks.sell.mockReset();
    mocks.sellBatch.mockReset();
    mocks.consume.mockReset();
    mocks.getAutoSell.mockReset();
    mocks.setAutoSell.mockReset();
    mocks.getProtection.mockReset();
    mocks.setProtection.mockReset();
    mocks.scavenge.mockReset();
    mocks.scavengeState.mockReset();
});

describe("website scavenging API", () => {
    const endpoint = () => url.replace(/\/sell$/, "/scavenge");
    const post = (body: object, headers = { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" }) =>
        fetch(endpoint(), { method: "POST", headers, body: JSON.stringify(body) });

    test("requires a session and a same-origin JSON request, using only the session owner", async () => {
        mocks.session = null;
        expect((await fetch(endpoint())).status).toBe(401);
        expect((await post({})).status).toBe(401);
        mocks.session = { id: "owner" };
        expect((await post({}, { "Content-Type": "application/json", "X-Requested-With": "" })).status).toBe(400);
        expect(mocks.scavenge).not.toHaveBeenCalled();
        mocks.scavengeState.mockResolvedValue({ nextScavengeAt: "2030-01-01T00:00:00.000Z" });
        const state = await fetch(endpoint());
        expect(state.headers.get("cache-control")).toBe("no-store");
        expect(await state.json()).toEqual({ nextScavengeAt: "2030-01-01T00:00:00.000Z", serverTime: expect.any(Number) });
        expect(mocks.scavengeState).toHaveBeenCalledWith("owner");
        mocks.scavenge.mockResolvedValue({ status: "cooldown", nextScavengeAt: "2030-01-01T00:00:00.000Z", remainingMs: 1000 });
        const cooldown = await post({ playerId: "other" });
        expect(cooldown.status).toBe(409);
        expect(await cooldown.json()).toMatchObject({ status: "cooldown", nextScavengeAt: "2030-01-01T00:00:00.000Z", serverTime: expect.any(Number) });
        expect(mocks.scavenge).toHaveBeenCalledWith("owner");
    });

    test("reports found rewards, autosale and full backpacks", async () => {
        mocks.scavenge.mockResolvedValueOnce({
            status: "found", finds: [{ key: "wild_berries", item: items.wild_berries, quantity: 2, price: 4, odds: 20,
                pinnedIngredient: true, autoSale: { status: "sold", proceeds: 8 } }],
            experienceAwarded: 32, progression: { levelsGained: 1, skillPointsGained: 1 },
            nextScavengeAt: "2030-01-01T00:00:00.000Z",
        }).mockResolvedValueOnce({ status: "full", used: 10, capacity: 10 });
        const found = await post({});
        expect(await found.json()).toMatchObject({
            status: "found", finds: [{ item: { key: "wild_berries", name: "Wild Berries" }, quantity: 2,
                pinnedIngredient: true, autoSale: { status: "sold", proceeds: 8 } }],
            experienceAwarded: 32, levelsGained: 1,
            serverTime: expect.any(Number),
        });
        const full = await post({});
        expect(full.status).toBe(409);
        expect(await full.json()).toEqual({ status: "full", used: 10, capacity: 10 });
    });
});

describe("sale protections API", () => {
    const endpoint = () => url.replace(/\/sell$/, "/sale-protections");
    const put = (body: object, headers = { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" }) =>
        fetch(endpoint(), { method: "PUT", headers, body: JSON.stringify(body) });

    test("requires login, validates selections and always uses the session owner", async () => {
        mocks.session = null;
        expect((await fetch(endpoint())).status).toBe(401);
        expect((await put({ kind: "item", value: "fieldstone", enabled: true })).status).toBe(401);
        mocks.session = { id: "owner" };
        expect((await put({ kind: "item", value: "fieldstone", enabled: true }, { "Content-Type": "application/json", "X-Requested-With": "" })).status).toBe(400);
        for (const body of [
            { kind: "item", value: "__proto__", enabled: true },
            { kind: "category", value: "Invalid", enabled: true },
            { kind: "rarity", value: "Invalid", enabled: true },
            { kind: "other", value: "Common", enabled: true },
            { kind: "item", value: "fieldstone", enabled: "yes" },
        ]) expect((await put(body)).status).toBe(400);
        expect(mocks.setProtection).not.toHaveBeenCalled();
        mocks.getProtection.mockResolvedValue({ items: ["fieldstone"], categories: [], rarities: [] });
        const get = await fetch(endpoint());
        expect(get.headers.get("cache-control")).toBe("no-store");
        expect(await get.json()).toMatchObject({ items: ["fieldstone"], catalog: expect.arrayContaining([expect.objectContaining({ key: "fieldstone" })]) });
        expect(mocks.getProtection).toHaveBeenCalledWith("owner");
        mocks.setProtection.mockResolvedValue({ items: ["fieldstone"], categories: ["Material"], rarities: [] });
        expect((await put({ kind: "category", value: "Material", enabled: true, playerId: "other" })).status).toBe(200);
        expect(mocks.setProtection).toHaveBeenCalledWith("owner", "category", "Material", true);
    });
});

describe("auto-sell settings API", () => {
    const endpoint = () => url.replace(/\/sell$/, "/auto-sell");
    const put = (body: object, headers = { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" }) =>
        fetch(endpoint(), { method: "PUT", headers, body: JSON.stringify(body) });

    test("requires authentication and a same-origin JSON update", async () => {
        mocks.session = null;
        expect((await fetch(endpoint())).status).toBe(401);
        expect((await put({ enabled: true })).status).toBe(401);
        mocks.session = { id: "owner" };
        expect((await put({ enabled: true }, { "Content-Type": "application/json", "X-Requested-With": "" })).status).toBe(400);
        expect((await put({ enabled: "true" })).status).toBe(400);
        expect(mocks.setAutoSell).not.toHaveBeenCalled();
    });

    test("reads and updates only the session owner's setting and enforces the unlock", async () => {
        mocks.getAutoSell.mockResolvedValue({ unlocked: true, enabled: false });
        const get = await fetch(endpoint());
        expect(get.headers.get("cache-control")).toBe("no-store");
        expect(await get.json()).toEqual({ unlocked: true, enabled: false });
        expect(mocks.getAutoSell).toHaveBeenCalledWith("owner");
        mocks.setAutoSell.mockResolvedValueOnce("locked").mockResolvedValueOnce({ unlocked: true, enabled: true });
        expect((await put({ enabled: true, playerId: "other" })).status).toBe(409);
        const saved = await put({ enabled: true, playerId: "other" });
        expect(await saved.json()).toEqual({ unlocked: true, enabled: true });
        expect(mocks.setAutoSell).toHaveBeenCalledWith("owner", true);
    });
});

describe("website item use and bulk sales", () => {
    const post = (path: string, body: object, headers = { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" }) =>
        fetch(url.replace(/\/sell$/, path), { method: "POST", headers, body: JSON.stringify(body) });

    test("requires login and a same-origin JSON request", async () => {
        mocks.session = null;
        expect((await post("/use", { item: "wild_berries" })).status).toBe(401);
        mocks.session = { id: "owner" };
        expect((await post("/sell-batch", { items: [] }, { "Content-Type": "application/json", "X-Requested-With": "" })).status).toBe(400);
        expect(mocks.consume).not.toHaveBeenCalled();
        expect(mocks.sellBatch).not.toHaveBeenCalled();
    });

    test("uses a consumable for the logged-in user and reports stale inventory", async () => {
        mocks.consume.mockResolvedValueOnce({ status: "used", bonus: { type: "scavengeRarity", multiplier: 1.06, durationMinutes: 25 } }).mockResolvedValueOnce("unowned");
        const result = await post("/use", { item: "wild_berries", playerId: "other" });
        expect(result.status).toBe(200);
        expect(await result.json()).toMatchObject({ item: "Wild Berries", effect: expect.stringContaining("1.06×"), durationMinutes: 25 });
        expect(mocks.consume).toHaveBeenCalledWith("owner", "wild_berries");
        expect((await post("/use", { item: "wild_berries" })).status).toBe(409);
        expect((await post("/use", { item: "iron_ore" })).status).toBe(400);
        expect((await post("/use", { item: "__proto__" })).status).toBe(400);
    });

    test("reports the XP and level changes from an XP consumable", async () => {
        mocks.consume.mockResolvedValue({
            status: "xp", experienceAwarded: 175,
            progression: { currentLevel: 3, levelsGained: 2, skillPointsGained: 2 },
        });
        const result = await post("/use", { item: "flat_xp_tome_common" });
        expect(result.status).toBe(200);
        expect(await result.json()).toEqual({
            item: "Common XP Tome", experienceAwarded: 175, level: 3, levelsGained: 2, skillPointsGained: 2,
        });
    });

    test("sells a selection for the session owner and reports failures without partial success", async () => {
        mocks.sellBatch.mockResolvedValueOnce({ status: "sold", proceeds: 26, items: [
            { item: items.wild_berries, amount: 2, proceeds: 8, unequipped: false },
            { item: items.iron_ore, amount: 1, proceeds: 18, unequipped: false },
        ] }).mockResolvedValueOnce({ status: "unowned", key: "iron_ore", owned: 0 })
            .mockResolvedValueOnce({ status: "invalid" });
        const selection = [{ item: "wild_berries", quantity: 2 }, { item: "iron_ore", quantity: 1 }];
        const result = await post("/sell-batch", { playerId: "other", items: selection });
        expect(result.status).toBe(200);
        expect(await result.json()).toMatchObject({ proceeds: 26, items: [{ item: "Wild Berries", quantity: 2 }, { item: "Iron Ore", quantity: 1 }] });
        expect(mocks.sellBatch).toHaveBeenCalledWith("owner", selection);
        const stale = await post("/sell-batch", { items: selection });
        expect(stale.status).toBe(409);
        expect(await stale.json()).toMatchObject({ item: "iron_ore", owned: 0, error: expect.stringContaining("Nothing was sold") });
        expect((await post("/sell-batch", { items: selection })).status).toBe(400);
        for (const invalid of [[], [{ item: "wild_berries", quantity: 0 }], [{ item: "wild_berries", quantity: 1.5 }], [null]]) {
            expect((await post("/sell-batch", { items: invalid })).status).toBe(400);
        }
    });
});

const sell = (body: object) => fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

describe("website item sales", () => {
    test("requires login and JSON", async () => {
        mocks.session = null;
        expect((await sell({ item: "wild_berries", quantity: 1 })).status).toBe(401);
        mocks.session = { id: "owner" };
        expect((await fetch(url, { method: "POST", body: "item=wild_berries&quantity=1" })).status).toBe(415);
        expect(mocks.sell).not.toHaveBeenCalled();
    });

    test("uses the session owner and reports sale proceeds", async () => {
        mocks.sell.mockResolvedValue({ status: "sold", item: items.wild_berries, amount: 1, proceeds: 4, unequipped: false });
        const result = await sell({ playerId: "another-player", item: "wild_berries", quantity: 1 });
        expect(result.status).toBe(200);
        expect(result.headers.get("cache-control")).toBe("no-store");
        expect(mocks.sell).toHaveBeenCalledWith("owner", "wild_berries", 1, undefined, false);
        expect(await result.json()).toEqual({ item: "Wild Berries", quantity: 1, proceeds: 4, unequipped: false });
    });

    test("requires explicit confirmation to sell tools and rejects equipped tools", async () => {
        mocks.sell.mockResolvedValueOnce({ status: "confirmation-required" })
            .mockResolvedValueOnce({ status: "equipped" });
        const unconfirmed = await sell({ item: "iron_pick", quantity: 1 });
        expect(unconfirmed.status).toBe(409);
        expect((await unconfirmed.json()).error).toContain("Confirm");
        expect(mocks.sell).toHaveBeenCalledWith("owner", "iron_pick", 1, undefined, false);
        const confirmed = await sell({ item: "iron_pick", quantity: 1, confirmed: true });
        expect(confirmed.status).toBe(409);
        expect((await confirmed.json()).error).toContain("Unequip");
        expect(mocks.sell).toHaveBeenLastCalledWith("owner", "iron_pick", 1, undefined, true);
    });

    test("rejects malformed, fractional, negative and unsafe quantities", async () => {
        for (const body of [{ quantity: 1 }, { item: "iron_pick", quantity: 0 }, { item: "iron_pick", quantity: -1 },
            { item: "iron_pick", quantity: 1.5 }, { item: "iron_pick", quantity: "1" },
            { item: "iron_pick", quantity: Number.MAX_SAFE_INTEGER + 1 }, { item: "wild_berries", quantity: 1, confirmed: "yes" }]) {
            expect((await sell(body)).status).toBe(400);
        }
        expect(mocks.sell).not.toHaveBeenCalled();
    });

    test("reports invalid or insufficient inventory without a success response", async () => {
        mocks.sell.mockResolvedValueOnce({ status: "invalid" }).mockResolvedValueOnce({ status: "unowned", owned: 2 });
        expect((await sell({ item: "missing", quantity: 1 })).status).toBe(400);
        const result = await sell({ item: "wild_berries", quantity: 3 });
        expect(result.status).toBe(409);
        expect(await result.json()).toMatchObject({ owned: 2 });
    });

    test("rejects protected ingredients in single and batch sales", async () => {
        mocks.sell.mockResolvedValue({ status: "protected" });
        const single = await sell({ item: "iron_ore", quantity: 1 });
        expect(single.status).toBe(409);
        expect((await single.json()).error).toContain("protected");
        mocks.sellBatch.mockResolvedValue({ status: "protected", key: "iron_pick" });
        const batch = await fetch(url.replace(/\/sell$/, "/sell-batch"), {
            method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
            body: JSON.stringify({ items: [{ item: "iron_pick", quantity: 1 }] }),
        });
        expect(batch.status).toBe(409);
        expect((await batch.json()).error).toContain("bulk-sale tool restriction");
    });

    test("reports stale prices without selling single or batch selections", async () => {
        mocks.sell.mockResolvedValue({ status: "price-changed" });
        const single = await sell({ item: "iron_ore", quantity: 1, expectedPrice: 18 });
        expect(single.status).toBe(409);
        expect((await single.json()).error).toContain("price changed");
        expect(mocks.sell).toHaveBeenCalledWith("owner", "iron_ore", 1, 18, false);
        mocks.sellBatch.mockResolvedValue({ status: "price-changed", key: "iron_ore" });
        const batch = await fetch(url.replace(/\/sell$/, "/sell-batch"), {
            method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
            body: JSON.stringify({ items: [{ item: "iron_ore", quantity: 1, expectedPrice: 18 }] }),
        });
        expect(batch.status).toBe(409);
        expect((await batch.json()).error).toContain("Nothing was sold");
    });
});
