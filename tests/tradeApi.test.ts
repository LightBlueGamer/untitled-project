import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

vi.mock("../src/web/auth.js", () => ({ loadSession: vi.fn(async (cookie?: string) => cookie ? { id: "alice" } : null) }));
vi.mock("../src/game/economy/auctionStorage.js", () => ({ auctionInventory: vi.fn(async () => []) }));
vi.mock("../src/game/companions/companionDuelStorage.js", () => ({ searchDuelPlayers: vi.fn(async () => []) }));
vi.mock("../src/game/economy/tradeStorage.js", () => {
    class TradeError extends Error { constructor(message: string, public readonly status = 400) { super(message); } }
    return {
        TradeError, listTrades: vi.fn(async () => ({ trades: [], claims: [] })),
        getTrade: vi.fn(async () => ({ status: "active", revision: 3, assets: [] })),
        tradeInventory: vi.fn(async () => []),
        createTrade: vi.fn(async () => "52e5e2e8-47d1-445a-8c34-d6422595e675"),
        acceptTrade: vi.fn(), cancelTrade: vi.fn(), claimTradeAsset: vi.fn(), addTradeAsset: vi.fn(),
        removeTradeAsset: vi.fn(), setTradeReady: vi.fn(), confirmTrade: vi.fn(),
    };
});

import router from "../src/api/routes/trades.js";
import { addTradeAsset, confirmTrade, getTrade } from "../src/game/economy/tradeStorage.js";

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

describe("trade API", () => {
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
