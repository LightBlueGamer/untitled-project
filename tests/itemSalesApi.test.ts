import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const mocks = vi.hoisted(() => ({ session: null as { id: string } | null, sell: vi.fn(), sellBatch: vi.fn(), consume: vi.fn() }));
vi.mock("../src/auth.js", () => ({ loadSession: async () => mocks.session }));
vi.mock("../src/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
vi.mock("../src/itemStorage.js", async importOriginal => ({
    ...await importOriginal<typeof import("../src/itemStorage.js")>(),
    sellPlayerItem: mocks.sell,
    sellPlayerItems: mocks.sellBatch,
    consumePlayerItem: mocks.consume,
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
        mocks.consume.mockResolvedValueOnce("used").mockResolvedValueOnce("unowned");
        const result = await post("/use", { item: "wild_berries", playerId: "other" });
        expect(result.status).toBe(200);
        expect(await result.json()).toMatchObject({ item: "Wild Berries", effect: expect.stringContaining("1.05×"), durationMinutes: 20 });
        expect(mocks.consume).toHaveBeenCalledWith("owner", "wild_berries");
        expect((await post("/use", { item: "wild_berries" })).status).toBe(409);
        expect((await post("/use", { item: "iron_ore" })).status).toBe(400);
        expect((await post("/use", { item: "__proto__" })).status).toBe(400);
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

    test("uses the session owner and reports sale proceeds and unequipped tools", async () => {
        mocks.sell.mockResolvedValue({ status: "sold", item: items.iron_pick, amount: 1, proceeds: 50, unequipped: true });
        const result = await sell({ playerId: "another-player", item: "iron_pick", quantity: 1 });
        expect(result.status).toBe(200);
        expect(result.headers.get("cache-control")).toBe("no-store");
        expect(mocks.sell).toHaveBeenCalledWith("owner", "iron_pick", 1);
        expect(await result.json()).toEqual({ item: "Iron Pick", quantity: 1, proceeds: 50, unequipped: true });
    });

    test("rejects malformed, fractional, negative and unsafe quantities", async () => {
        for (const body of [{ quantity: 1 }, { item: "iron_pick", quantity: 0 }, { item: "iron_pick", quantity: -1 },
            { item: "iron_pick", quantity: 1.5 }, { item: "iron_pick", quantity: "1" },
            { item: "iron_pick", quantity: Number.MAX_SAFE_INTEGER + 1 }]) {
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
        mocks.sellBatch.mockResolvedValue({ status: "protected", key: "iron_ore" });
        const batch = await fetch(url.replace(/\/sell$/, "/sell-batch"), {
            method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
            body: JSON.stringify({ items: [{ item: "iron_ore", quantity: 1 }] }),
        });
        expect(batch.status).toBe(409);
        expect((await batch.json()).error).toContain("Nothing was sold");
    });
});
