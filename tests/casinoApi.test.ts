import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const mocks = vi.hoisted(() => ({
    query: vi.fn(),
    findById: vi.fn(),
    invalidate: vi.fn(),
    cache: { get: vi.fn(), set: vi.fn(), del: vi.fn() },
}));

vi.mock("../src/web/auth.js", () => ({
    loadSession: async () => ({ id: "player-1" }),
    isDeveloper: () => false,
}));
vi.mock("../src/core/database.js", () => ({
    getPool: () => ({ query: mocks.query }),
    getCache: () => mocks.cache,
}));
vi.mock("../src/classes/Player.js", () => ({
    default: {
        findById: mocks.findById,
        invalidate: mocks.invalidate,
        exists: vi.fn(),
    },
}));
vi.mock("../src/api/lobbies.js", () => ({ default: vi.fn() }));
vi.mock("../src/game/players/accountDeletion.js", () => ({ dealProblem: vi.fn(async () => null), deletionBlockers: vi.fn() }));
vi.mock("../src/game/players/betaTesters.js", () => ({
    isBetaTester: vi.fn(async () => true),
}));
vi.mock("node:crypto", async importOriginal => ({
    ...await importOriginal<typeof import("node:crypto")>(), randomInt: vi.fn(() => 0),
}));

import casinoRouter from "../src/api/casino.js";
import { plinkoMultipliers } from "../src/api/casino/plinko.js";
import { versionedPicture } from "./pictureUrl.js";

let server: Server;
let baseUrl: string;

beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/casino", casinoRouter);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    baseUrl = `http://127.0.0.1:${address.port}/api/casino`;
});

afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

beforeEach(() => {
    mocks.query.mockReset();
    mocks.invalidate.mockReset();
    mocks.cache.get.mockReset();
    mocks.cache.set.mockReset();
    mocks.cache.del.mockReset();
    mocks.findById.mockReset().mockResolvedValue({
        id: "player-1",
        balance: 1000,
        casinoCashbackRate: 0.1,
    });
});

function mockCasinoQueries(cashbackRows: object[] = []) {
    mocks.query.mockImplementation(async (sql: string) => {
        if (sql.includes("FROM casino_cashback")) return { rows: cashbackRows };
        if (sql.includes("UPDATE players")) return { rowCount: 1, rows: [{ balance: "1000" }] };
        return { rowCount: 1, rows: [] };
    });
}

function cashbackCalls() {
    return mocks.query.mock.calls.filter(([sql]) => String(sql).includes("INSERT INTO casino_cashback"));
}

function binomial(rows: number, slot: number): number {
    let result = 1;
    for (let i = 1; i <= slot; i++) result = result * (rows - slot + i) / i;
    return result;
}

describe("house casino cashback", () => {
    test("every Plinko setting returns less than the bet on average", () => {
        for (const risk of ["low", "medium", "high"] as const) {
            for (let rows = 8; rows <= 16; rows++) {
                const expected = plinkoMultipliers(rows, risk)
                    .reduce((sum, multiplier, slot) => sum + multiplier * binomial(rows, slot) / 2 ** rows, 0);
                expect(expected).toBeLessThan(1);
            }
        }
    });

    test("returns the cashback rate and today's status", async () => {
        mockCasinoQueries([
            { day: "2026-12-24", net_loss: "500", rate: 0.1, paid_amount: null, is_today: true },
            { day: "2026-12-23", net_loss: "400", rate: 0.1, paid_amount: "40", is_today: false },
        ]);
        const response = await fetch(`${baseUrl}/balance`);
        expect(await response.json()).toEqual({
            balance: 1000,
            casinoCashbackRate: 0.1,
            cashback: { rate: 0.1, cap: 1000, todayNetLoss: 500, todayCashback: 50, lastPaid: { day: "2026-12-23", amount: 40 } },
        });
    });

    test("Plinko pays unboosted multipliers and records the net loss for cashback", async () => {
        mockCasinoQueries();
        const response = await fetch(`${baseUrl}/plinko`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ bet: 10, balls: 1, rows: 8, risk: "low" }),
        });
        expect(response.status).toBe(200);
        const result = await response.json();
        expect(result.casinoCashbackRate).toBe(0.1);
        expect(result.multipliers).toEqual(plinkoMultipliers(8, "low"));
        expect(result.drops[0].payout).toBe(Math.floor(10 * result.multipliers[result.drops[0].slot]));
        expect(cashbackCalls()).toHaveLength(1);
        expect(cashbackCalls()[0][1]).toEqual(["player-1", 10 - result.drops[0].payout, 0.1]);
    });

    test.each([3, 5, 8])("pays a Pass the Bills winner 95%% of the pot at %i players", async players => {
        mockCasinoQueries();
        const response = await fetch(`${baseUrl}/bills`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ bet: 10, players }),
        });
        const result = await response.json();
        expect(result.multiplier).toBe(0.95);
        expect(result.pot).toBe(30 * players);
        expect(result.winner).toBe(0);
        expect(result.payout).toBe(Math.floor(30 * players * 0.95));
        expect(cashbackCalls()[0][1]).toEqual(["player-1", 30 - result.payout, 0.1]);
    });
});

describe("Painiataro runs", () => {
    test("provides thumbnails for owned powers and shop offers", async () => {
        mocks.cache.get.mockResolvedValue(JSON.stringify({
            bet: 100, betaBalance: 0, round: 3, quota: 294, quotaMultiplier: 1.4,
            prizeMultiplier: 1.11, roundScore: 300, turnsUsed: 1, discardsUsed: 0,
            hand: [], deck: [], discarded: [], phase: "checkpoint", powers: [{ key: "sootsqueak" }],
            powerOffers: ["coinling"], shopResolved: false,
        }));
        const response = await fetch(`${baseUrl}/painiataro`, { headers: { "X-Beta-Mode": "1" } });
        expect(response.status).toBe(200);
        const result = await response.json();
        expect(result.powers[0]).toMatchObject({ imageUrl: expect.stringMatching(versionedPicture("/api/companions/image/sootsqueak")),
            thumbnailUrl: expect.stringMatching(versionedPicture("/api/companions/thumbnail/sootsqueak")) });
        expect(result.powers[0]).not.toHaveProperty("effect");
        expect(result.powerOffers[0]).toMatchObject({ imageUrl: expect.stringMatching(versionedPicture("/api/companions/image/coinling")),
            thumbnailUrl: expect.stringMatching(versionedPicture("/api/companions/thumbnail/coinling")) });
        expect(result.powerOffers[0]).not.toHaveProperty("effect");
    });
    test("persists checkpoint offers and enforces a single purchase before continuing", async () => {
        let cached = JSON.stringify({
            bet: 100, betaBalance: 0, round: 3, quota: 294, quotaMultiplier: 1.4,
            prizeMultiplier: 1.11, roundScore: 300, turnsUsed: 1, discardsUsed: 0,
            hand: [], deck: [], discarded: [], phase: "checkpoint",
        });
        mocks.cache.get.mockImplementation(async () => cached);
        mocks.cache.set.mockImplementation(async (_key, value: string) => { cached = value; });
        const headers = { "Content-Type": "application/json", "X-Beta-Mode": "1" };
        const get = async () => (await fetch(`${baseUrl}/painiataro`, { headers })).json();
        const post = (path: string, body?: object) => fetch(`${baseUrl}/painiataro${path}`, {
            method: "POST", headers, body: body && JSON.stringify(body),
        });
        const checkpoint = await get();
        expect(checkpoint.powerOffers).toHaveLength(3);
        expect((await get()).powerOffers).toEqual(checkpoint.powerOffers);
        expect((await post("/continue")).status).toBe(400);
        expect((await post("/shop", { action: "buy", key: "not-an-offer" })).status).toBe(400);
        const choice = checkpoint.powerOffers[0];
        const bought = await post("/shop", { action: "buy", key: choice.key });
        expect(bought.status).toBe(200);
        expect(await bought.json()).toMatchObject({
            balance: 0, payout: 111 - choice.cost, shopResolved: true, powers: [{ key: choice.key }],
        });
        expect((await post("/shop", { action: "buy", key: choice.key })).status).toBe(400);
        const continued = await post("/continue");
        expect(continued.status).toBe(200);
        expect(await continued.json()).toMatchObject({ round: 4, status: "playing", powers: [{ key: choice.key }] });
    });

    test("deducts purchases from cash-out funds without charging the wallet", async () => {
        let cached = JSON.stringify({
            bet: 100, betaBalance: 0, round: 3, quota: 294, quotaMultiplier: 1.4,
            prizeMultiplier: 1.11, roundScore: 300, turnsUsed: 1, discardsUsed: 0,
            hand: [], deck: [], discarded: [], phase: "checkpoint",
            powerOffers: ["burrowbuck"], shopResolved: false,
        });
        mocks.cache.get.mockImplementation(async () => cached);
        mocks.cache.set.mockImplementation(async (_key, value: string) => { cached = value; });
        const headers = { "Content-Type": "application/json", "X-Beta-Mode": "1" };
        const bought = await fetch(`${baseUrl}/painiataro/shop`, {
            method: "POST", headers, body: JSON.stringify({ action: "buy", key: "burrowbuck" }),
        });
        expect(bought.status).toBe(200);
        expect(await bought.json()).toMatchObject({ balance: 0, payout: 105, shopResolved: true });
        const cashout = await fetch(`${baseUrl}/painiataro/cash-out`, { method: "POST", headers });
        expect(cashout.status).toBe(200);
        expect(await cashout.json()).toMatchObject({ balance: 105, payout: 105, status: "cashed-out" });
    });

    test("returns boss details and its effective limits", async () => {
        const state = {
            bet: 20, betaBalance: 980, round: 3, quota: 200, baseQuota: 166,
            quotaMultiplier: 1.05, prizeMultiplier: 1.11, roundScore: 0, turnsUsed: 0,
            discardsUsed: 0, hand: [], deck: [], discarded: [], phase: "playing",
            boss: { kind: "no-discards", name: "The Lockbox", description: "Normal discards are disabled this round." },
        };
        mocks.cache.get.mockResolvedValueOnce(JSON.stringify(state));
        const response = await fetch(`${baseUrl}/painiataro`, {
            headers: { "X-Beta-Mode": "1" },
        });

        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
            boss: state.boss, discardsRemaining: 0, handsRemaining: 3, maxSelectedCards: 5,
        });
    });

    test("lets the player choose one of two distinct bosses", async () => {
        let cached = JSON.stringify({
            bet: 20, betaBalance: 980, round: 3, quota: 200, baseQuota: 166,
            quotaMultiplier: 1.05, prizeMultiplier: 1.11, roundScore: 0, turnsUsed: 0,
            discardsUsed: 0, hand: [], deck: [], deckCards: [], discarded: [], phase: "boss-select",
            bossOffers: [
                { kind: "short-hands", name: "The Hourglass", description: "Only 2 scored hands." },
                { kind: "face-tax", name: "The Tithe", description: "Face cards lose chips." },
            ],
        });
        mocks.cache.get.mockImplementation(async () => cached);
        mocks.cache.set.mockImplementation(async (_key, value: string) => { cached = value; });
        const headers = { "Content-Type": "application/json", "X-Beta-Mode": "1" };
        const offers = await fetch(`${baseUrl}/painiataro`, { headers });
        expect((await offers.json()).bossOffers).toMatchObject([
            { kind: "short-hands", difficulty: "Medium", reward: 0.1 },
            { kind: "face-tax", difficulty: "Easy", reward: 0.02 },
        ]);
        const invalid = await fetch(`${baseUrl}/painiataro/boss`, {
            method: "POST", headers, body: JSON.stringify({ kind: "not-offered" }),
        });
        expect(invalid.status).toBe(400);
        const selected = await fetch(`${baseUrl}/painiataro/boss`, {
            method: "POST", headers, body: JSON.stringify({ kind: "face-tax" }),
        });
        expect(selected.status).toBe(200);
        expect(await selected.json()).toMatchObject({
            status: "playing", boss: { kind: "face-tax", difficulty: "Easy", reward: 0.02 }, bossOffers: [],
        });
        expect(JSON.parse(cached).boss.reward).toBe(0.02);
    });

    test("skins a companion after round 30 for half the pot without resolving the shop", async () => {
        let cached = JSON.stringify({
            bet: 100, betaBalance: 900, round: 31, quota: 1000, quotaMultiplier: 1.1,
            prizeMultiplier: 1.51, roundScore: 1000, turnsUsed: 1, discardsUsed: 0,
            hand: [], deck: [], deckCards: [], discarded: [], phase: "checkpoint",
            powers: [{ key: "burrowbuck" }], powerOffers: ["coinling"], shopResolved: false,
        });
        mocks.cache.get.mockImplementation(async () => cached);
        mocks.cache.set.mockImplementation(async (_key, value: string) => { cached = value; });
        const headers = { "Content-Type": "application/json", "X-Beta-Mode": "1" };
        const before = await fetch(`${baseUrl}/painiataro`, { headers });
        expect(await before.json()).toMatchObject({ payout: 151, skinAvailable: true, skinCost: 76 });
        const skinned = await fetch(`${baseUrl}/painiataro/shop`, {
            method: "POST", headers, body: JSON.stringify({ action: "skin", key: "burrowbuck" }),
        });
        expect(skinned.status).toBe(200);
        expect(await skinned.json()).toMatchObject({
            powers: [], pelts: [{ key: "burrowbuck" }],
            peltUsed: true, shopResolved: false, payout: 75, skinAvailable: false,
        });
        expect(JSON.parse(cached).powerSpent).toBe(76);
    });

    test("persists power activation and rejects repeat use", async () => {
        let cached = JSON.stringify({
            bet: 100, betaBalance: 900, round: 4, quota: 175, baseQuota: 175,
            quotaMultiplier: 1.055, prizeMultiplier: 1.1325, roundScore: 0, turnsUsed: 0,
            discardsUsed: 0, hand: [], deck: [], discarded: [], phase: "playing",
            powers: [{ key: "rippletail" }],
        });
        mocks.cache.get.mockImplementation(async () => cached);
        mocks.cache.set.mockImplementation(async (_key, value: string) => { cached = value; });
        const headers = { "Content-Type": "application/json", "X-Beta-Mode": "1" };
        const activate = () => fetch(`${baseUrl}/painiataro/power`, {
            method: "POST", headers, body: JSON.stringify({ key: "rippletail" }),
        });
        const response = await activate();
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
            quota: 75, nextQuota: 135,
            powers: [{ key: "rippletail", available: false, cooldownRounds: 3 }],
        });
        const repeat = await activate();
        expect(repeat.status).toBe(400);
        expect(await repeat.json()).toEqual({ error: "Rippletail is already active" });
    });

    test("is hidden outside beta and requires a $20 minimum there", async () => {
        const regular = await fetch(`${baseUrl}/painiataro`);
        expect(regular.status).toBe(404);

        const invalid = await fetch(`${baseUrl}/painiataro/start`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Beta-Mode": "1" },
            body: JSON.stringify({ bet: 19 }),
        });
        expect(invalid.status).toBe(400);
        expect(await invalid.json()).toEqual({
            error: "Bet must be a whole number of at least 20",
        });

        mocks.query.mockResolvedValueOnce({ rowCount: 1, rows: [{ balance: "980" }] });
        const response = await fetch(`${baseUrl}/painiataro/start`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Beta-Mode": "1" },
            body: JSON.stringify({ bet: 20, balance: 1000 }),
        });
        expect(response.status).toBe(200);
        const game = await response.json();
        expect(game).toMatchObject({
            active: true,
            status: "playing",
            bet: 20,
            round: 1,
            quota: 325,
            handsRemaining: 3,
            discardsRemaining: 3,
            balance: 980,
        });
        expect(game.hand).toHaveLength(8);
        expect(game.deckCards).toHaveLength(52);
        expect(game.deckCards[0]).toMatchObject({ rank: "A", suit: "♠" });
        expect(game.deckCards[51]).toMatchObject({ rank: "2", suit: "♣" });
        expect(mocks.cache.set).toHaveBeenCalledWith(
            "painiataro:player-1",
            expect.any(String),
            { EX: 7 * 24 * 60 * 60 },
        );
    });

    test("discarding replaces cards without using a scored hand", async () => {
        const state = {
            bet: 20,
            betaBalance: 980,
            round: 1,
            quota: 150,
            quotaMultiplier: 1.4,
            prizeMultiplier: 1.07,
            roundScore: 0,
            turnsUsed: 0,
            discardsUsed: 0,
            hand: [
                { id: "A♠", rank: "A", suit: "♠" },
                { id: "2♥", rank: "2", suit: "♥" },
            ],
            deck: Array.from({ length: 8 }, (_, index) => ({
                id: `${index}♣`, rank: "3", suit: "♣",
            })),
            discarded: [],
            phase: "playing",
        };
        mocks.cache.get.mockResolvedValueOnce(JSON.stringify(state));
        mocks.query.mockResolvedValueOnce({ rows: [{ balance: "980" }] });
        const response = await fetch(`${baseUrl}/painiataro/action`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Beta-Mode": "1" },
            body: JSON.stringify({ action: "discard", cardIds: ["A♠"] }),
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
            active: true,
            turnsUsed: 0,
            handsRemaining: 3,
            lastAction: "discard",
            discardsUsed: 1,
            discardsRemaining: 2,
        });
        const saved = JSON.parse(mocks.cache.set.mock.calls[0][1]);
        expect(saved.hand).toHaveLength(8);
        expect(saved.discarded).toHaveLength(1);
    });

    test("scores selected cards and consumes exactly one scored hand", async () => {
        const state = {
            bet: 20,
            betaBalance: 980,
            round: 1,
            quota: 1_000,
            quotaMultiplier: 1.4,
            prizeMultiplier: 1.07,
            roundScore: 0,
            turnsUsed: 0,
            discardsUsed: 0,
            hand: [
                { id: "K♠", rank: "K", suit: "♠" },
                { id: "K♥", rank: "K", suit: "♥" },
                { id: "3♣", rank: "3", suit: "♣" },
            ],
            deck: [{ id: "4♦", rank: "4", suit: "♦" }],
            discarded: [],
            phase: "playing",
        };
        mocks.cache.get.mockResolvedValueOnce(JSON.stringify(state));
        const response = await fetch(`${baseUrl}/painiataro/action`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Beta-Mode": "1" },
            body: JSON.stringify({ action: "score", cardIds: ["K♠", "K♥"] }),
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
            active: true,
            roundScore: 68,
            turnsUsed: 1,
            handsRemaining: 2,
            lastScore: { name: "Pair", cardTotal: 24, score: 68 },
        });
    });

    test("quitting forfeits the stake and ends the stored run", async () => {
        const state = {
            bet: 20,
            betaBalance: 980,
            round: 1,
            quota: 150,
            quotaMultiplier: 1.4,
            prizeMultiplier: 1.07,
            roundScore: 0,
            turnsUsed: 0,
            discardsUsed: 0,
            hand: [{ id: "A♠", rank: "A", suit: "♠" }],
            deck: [],
            discarded: [],
            phase: "playing",
        };
        mocks.cache.get.mockResolvedValueOnce(JSON.stringify(state));
        const response = await fetch(`${baseUrl}/painiataro/quit`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Beta-Mode": "1" },
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
            active: false,
            status: "forfeited",
            payout: 0,
            balance: 980,
        });
        expect(mocks.cache.del).toHaveBeenCalledWith("painiataro:player-1");
    });
});
