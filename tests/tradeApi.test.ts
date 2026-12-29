import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const mocks = vi.hoisted(() => ({ inventory: vi.fn(), trade: vi.fn() }));
vi.mock("../src/web/auth.js", () => ({ loadSession: vi.fn(async (cookie?: string) => cookie ? { id: "alice" } : null) }));
vi.mock("../src/game/economy/auctionStorage.js", () => ({ auctionInventory: vi.fn(async () => []) }));
vi.mock("../src/game/companions/companionDuelStorage.js", () => ({ searchDuelPlayers: vi.fn(async () => []) }));
vi.mock("../src/game/economy/tradeStorage.js", () => {
    class TradeError extends Error { constructor(message: string, public readonly status = 400) { super(message); } }
    return {
        TradeError, listTrades: vi.fn(async () => ({ trades: [], claims: [] })),
        getTrade: mocks.trade,
        tradeInventory: mocks.inventory,
        createTrade: vi.fn(async () => "52e5e2e8-47d1-445a-8c34-d6422595e675"),
        acceptTrade: vi.fn(), cancelTrade: vi.fn(), claimTradeAsset: vi.fn(), addTradeAsset: vi.fn(),
        removeTradeAsset: vi.fn(), setTradeReady: vi.fn(), confirmTrade: vi.fn(),
    };
});

import router from "../src/api/routes/trades.js";
import { addTradeAsset, confirmTrade, getTrade } from "../src/game/economy/tradeStorage.js";
import { versionedPicture } from "./pictureUrl.js";

const id = "52e5e2e8-47d1-445a-8c34-d6422595e675";
let server: Server;
let base: string;
beforeAll(async () => {
    const app = express();
    app.use("/api/trades", router);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test address");
    base = `http://127.0.0.1:${address.port}/api/trades`;
});
afterAll(async () => { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); });
beforeAll(() => {
    mocks.trade.mockResolvedValue({ status: "active", revision: 3, assets: [] });
    mocks.inventory.mockResolvedValue([]);
});

describe("trade API", () => {
    test("provides gender-aware thumbnails for inventory and offered companions", async () => {
        mocks.inventory.mockResolvedValueOnce([
            { kind: "companion", key: "sootsqueak", traits: { gender: "M" } },
            { kind: "companion", key: "sootsqueak~gold", traits: { gender: "F" } },
            { kind: "item", key: "berries" },
        ]);
        mocks.trade.mockResolvedValueOnce({ status: "active", revision: 3, assets: [
            { kind: "companion", key: "sootsqueak", details: { companion: { gender: "M" } } },
            { kind: "companion", key: "sootsqueak~gold", details: { companion: { gender: "F" } } },
            { kind: "item", key: "berries" },
        ] });
        const headers = { Cookie: "session" };
        const inventory = (await (await fetch(`${base}/inventory`, { headers })).json()).assets;
        const offers = (await (await fetch(`${base}/${id}`, { headers })).json()).trade.assets;
        for (const assets of [inventory, offers]) {
            expect(assets[0]).toMatchObject({ imageUrl: expect.stringMatching(versionedPicture("/api/companions/image/sootsqueak?gender=M")),
                thumbnailUrl: expect.stringMatching(versionedPicture("/api/companions/thumbnail/sootsqueak?gender=M")) });
            expect(assets[1].imageUrl).toContain("~gold");
            expect(assets[1]).not.toHaveProperty("thumbnailUrl");
            expect(assets[2]).not.toHaveProperty("thumbnailUrl");
        }
    });
    test("requires a login and protects mutations against cross-site requests", async () => {
        expect((await fetch(base)).status).toBe(401);
        expect((await fetch(`${base}/${id}/confirm`, {
            method: "POST", headers: { Cookie: "session", "Content-Type": "application/json" }, body: JSON.stringify({ revision: 3 }),
        })).status).toBe(400);
        expect(confirmTrade).not.toHaveBeenCalled();
    });

    test("passes the authenticated player and revision to trade actions", async () => {
        const headers = { Cookie: "session", "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" };
        expect((await fetch(`${base}/${id}`, { headers })).status).toBe(200);
        expect(getTrade).toHaveBeenCalledWith("alice", id);
        expect((await fetch(`${base}/${id}/add`, { method: "POST", headers,
            body: JSON.stringify({ kind: "item", key: "wild_berries", quantity: 2, revision: 3 }) })).status).toBe(200);
        expect(addTradeAsset).toHaveBeenCalledWith("alice", id, 3, { kind: "item", key: "wild_berries", quantity: 2 });
        expect((await fetch(`${base}/${id}/confirm`, { method: "POST", headers, body: JSON.stringify({ revision: 3 }) })).status).toBe(200);
        expect(confirmTrade).toHaveBeenCalledWith("alice", id, 3);
        expect((await fetch(`${base}/not-an-id`, { headers })).status).toBe(400);
    });
});
