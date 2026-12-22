import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import express, { type Router } from "express";
import http from "node:http";
import type { Server } from "node:http";

// Simulated Redis and Postgres shared by every router instance in this file.
const shared = vi.hoisted(() => ({
    cache: new Map<string, string>(),
    balance: 0,
    credits: [] as number[],
    delayMs: 0,
}));
const pause = () => new Promise(resolve => setTimeout(resolve, shared.delayMs));

vi.mock("../src/web/auth.js", () => ({
    loadSession: async () => ({ id: "player-1", username: "player-1" }),
    isDeveloper: () => false,
}));
vi.mock("../src/core/database.js", () => ({
    getPool: () => ({
        query: async (sql: string, params: unknown[] = []) => {
            if (sql.includes("UPDATE players")) {
                const [, delta, required] = params.map(Number);
                if (shared.balance < required) return { rowCount: 0, rows: [] };
                shared.balance += delta;
                shared.credits.push(delta);
                return { rowCount: 1, rows: [{ balance: String(shared.balance) }] };
            }
            if (sql.includes("SELECT data->>'balance'")) return { rowCount: 1, rows: [{ balance: String(shared.balance) }] };
            return { rowCount: 0, rows: [] };
        },
    }),
    getCache: () => ({
        get: async (key: string) => { const value = shared.cache.get(key) ?? null; await pause(); return value; },
        // GETDEL is atomic: the value is taken before any delay.
        getDel: async (key: string) => {
            const value = shared.cache.get(key) ?? null;
            shared.cache.delete(key);
            await pause();
            return value;
        },
        set: async (key: string, value: string, options: { NX?: boolean; XX?: boolean } = {}) => {
            if (options.NX && shared.cache.has(key)) return null;
            if (options.XX && !shared.cache.has(key)) return null;
            shared.cache.set(key, value);
            return "OK";
        },
        del: async (key: string) => (shared.cache.delete(key) ? 1 : 0),
    }),
}));
vi.mock("../src/classes/Player.js", () => ({
    default: {
        findById: vi.fn(async () => ({ balance: shared.balance, casinoPayoutMultiplier: 1 })),
        invalidate: vi.fn(async () => {}),
        exists: vi.fn(async () => true),
    },
}));
vi.mock("../src/api/lobbies.js", () => ({ default: vi.fn() }));
vi.mock("../src/web/debugSettings.js", () => ({ debugLog: vi.fn(), isCasinoViewEnabled: vi.fn(async () => false) }));
vi.mock("../src/game/players/betaTesters.js", () => ({ isBetaTester: vi.fn(async () => true) }));
// Every card is a 5, so fresh hands are 10 vs 10: never a natural blackjack.
vi.mock("node:crypto", async importOriginal => ({
    ...await importOriginal<typeof import("node:crypto")>(),
    randomInt: (max: number) => (max === 13 ? 4 : 0),
}));

type Instance = { server: Server; port: number };
const instances: Instance[] = [];

async function serve(router: Router): Promise<Instance> {
    const app = express();
    app.use(express.json());
    app.use("/api/casino", router);
    const server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const instance = { server, port: (server.address() as { port: number }).port };
    instances.push(instance);
    return instance;
}

/** A fresh copy of the casino module: its own in-process locks, same shared cache and balance. */
async function freshRouter(): Promise<Router> {
    vi.resetModules();
    return (await import("../src/api/casino.js")).default;
}

function send(instance: Instance, method: string, path: string, body?: object, abortAfterMs?: number) {
    return new Promise<number | "aborted">(resolve => {
        const payload = body ? JSON.stringify(body) : "";
        const request = http.request({
            port: instance.port, method, path: `/api/casino${path}`,
            headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload), "X-Beta-Mode": "1" },
        }, response => { response.resume(); response.on("end", () => resolve(response.statusCode ?? 0)); });
        request.on("error", () => resolve("aborted"));
        request.end(payload);
        if (abortAfterMs !== undefined) setTimeout(() => { request.destroy(); resolve("aborted"); }, abortAfterMs);
    });
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const KEY = "blackjack:player-1";
// Bet 100 already taken; player 19 vs dealer 17, so standing wins 200.
const winningHand = () => shared.cache.set(KEY, JSON.stringify({
    bet: 100,
    player: [{ rank: "10", suit: "♠" }, { rank: "9", suit: "♥" }],
    dealer: [{ rank: "10", suit: "♦" }, { rank: "7", suit: "♣" }],
    casinoPayoutMultiplier: 1,
}));

let instance: Instance;
beforeAll(async () => { instance = await serve(await freshRouter()); });
beforeEach(() => {
    shared.cache.clear();
    shared.balance = 1000;
    shared.credits = [];
    shared.delayMs = 150;
});
afterEach(async () => { await wait(shared.delayMs * 3); });
afterAll(async () => {
    await Promise.all(instances.map(({ server }) => new Promise<void>(resolve => server.close(() => resolve()))));
});

describe("blackjack settles each hand once", () => {
    test("a disconnected stand keeps the lock until it finishes, so a second stand cannot pay again", async () => {
        winningHand();
        const first = send(instance, "POST", "/blackjack/action", { action: "stand" }, 30);
        await wait(60);
        const second = await send(instance, "POST", "/blackjack/action", { action: "stand" });
        await first;
        await wait(shared.delayMs * 2);
        expect(second).toBe(429);
        expect(shared.credits).toEqual([200]);
        expect(shared.cache.has(KEY)).toBe(false);
    });

    test("two API instances standing at once pay the hand only once", async () => {
        const other = await serve(await freshRouter());
        winningHand();
        const results = await Promise.all([
            send(instance, "POST", "/blackjack/action", { action: "stand" }),
            send(other, "POST", "/blackjack/action", { action: "stand" }),
        ]);
        expect(results.sort()).toEqual([200, 404]);
        expect(shared.credits).toEqual([200]);
    });

    test("two starts racing on separate instances keep one hand and refund the other bet", async () => {
        const other = await serve(await freshRouter());
        const results = await Promise.all([
            send(instance, "POST", "/blackjack/start", { bet: 100 }),
            send(other, "POST", "/blackjack/start", { bet: 100 }),
        ]);
        expect(results.sort()).toEqual([200, 409]);
        expect(shared.credits).toEqual([-100, -100, 100]);
        expect(shared.balance).toBe(900);
        expect(shared.cache.has(KEY)).toBe(true);
    });
});

describe("Paniataro lock", () => {
    test("a disconnected request keeps the lock until it finishes", async () => {
        const first = send(instance, "GET", "/painiataro", undefined, 30);
        await wait(60);
        const second = await send(instance, "GET", "/painiataro");
        await first;
        expect(second).toBe(429);
    });
});
