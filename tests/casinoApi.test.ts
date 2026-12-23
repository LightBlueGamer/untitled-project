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
vi.mock("../src/game/players/betaTesters.js", () => ({
    isBetaTester: vi.fn(async () => true),
}));
vi.mock("node:crypto", () => ({ randomInt: vi.fn(() => 0) }));

import casinoRouter from "../src/api/casino.js";
import { applyHousePayoutBonus } from "../src/api/casino/shared.js";
import { plinkoMultipliers } from "../src/api/casino/plinko.js";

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
        balance: 1000,
        casinoPayoutMultiplier: 1.1,
    });
});

describe("house casino payout bonuses", () => {
    test("only boost Plinko multipliers above 1x and preserve base odds", () => {
        const base = plinkoMultipliers(8, "low");
        const boosted = plinkoMultipliers(8, "low", 1.1);
        expect(boosted[0]).toBeGreaterThan(base[0]);
        expect(boosted[4]).toBe(base[4]);
        expect(boosted).toHaveLength(base.length);
    });

    test("only boost winnings above the original stake", () => {
        expect(applyHousePayoutBonus(0, 100, 1.2)).toBe(0);
        expect(applyHousePayoutBonus(100, 100, 1.2)).toBe(100);
        expect(applyHousePayoutBonus(150, 100, 1.2)).toBe(160);
    });

    test("returns the active boost and shows adjusted Plinko multipliers", async () => {
        const [balanceResponse, plinkoResponse] = await Promise.all([
            fetch(`${baseUrl}/balance`),
            fetch(`${baseUrl}/plinko?rows=8&risk=low`),
        ]);
        expect(await balanceResponse.json()).toEqual({
            balance: 1000,
            casinoPayoutMultiplier: 1.1,
        });
        const plinko = await plinkoResponse.json();
        expect(plinko.casinoPayoutMultiplier).toBe(1.1);
        expect(plinko.multipliers).toEqual(plinkoMultipliers(8, "low", 1.1));
    });

    test("uses the active boost for Plinko settlement and returned multipliers", async () => {
        mocks.query.mockResolvedValueOnce({
            rowCount: 1,
            rows: [{ balance: "1000" }],
        }).mockResolvedValueOnce({ rowCount: 1 });
        const response = await fetch(`${baseUrl}/plinko`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Beta-Mode": "1" },
            body: JSON.stringify({ bet: 10, balls: 1, rows: 8, risk: "low" }),
        });
        expect(response.status).toBe(200);
        const result = await response.json();
        expect(result.casinoPayoutMultiplier).toBe(1.1);
        expect(result.multipliers).toEqual(plinkoMultipliers(8, "low", 1.1));
        expect(result.drops[0].payout).toBe(
            Math.floor(10 * result.multipliers[result.drops[0].slot]),
        );
    });

    test("applies the boost to solo Pass the Bills wins only", async () => {
        mocks.query.mockResolvedValueOnce({ rows: [] })
            .mockResolvedValueOnce({ rowCount: 1, rows: [{ balance: "1000" }] })
            .mockResolvedValueOnce({ rowCount: 1 });
        const response = await fetch(`${baseUrl}/bills`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ bet: 10, players: 3 }),
        });
        expect(response.status).toBe(200);
        const result = await response.json();
        expect(result.winner).toBe(0);
        expect(result.casinoPayoutMultiplier).toBe(1.1);
        expect(result.payout).toBe(result.stake + Math.floor((result.pot * result.multiplier - result.stake) * 1.1));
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
        expect(result.powers[0]).toMatchObject({ imageUrl: "/api/companions/image/sootsqueak",
            thumbnailUrl: "/api/companions/thumbnail/sootsqueak" });
        expect(result.powers[0]).not.toHaveProperty("effect");
        expect(result.powerOffers[0]).toMatchObject({ imageUrl: "/api/companions/image/coinling",
            thumbnailUrl: "/api/companions/thumbnail/coinling" });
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
            { kind: "face-tax", difficulty: "Easy", reward: 0.05 },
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
            status: "playing", boss: { kind: "face-tax", difficulty: "Easy", reward: 0.05 }, bossOffers: [],
        });
        expect(JSON.parse(cached).boss.reward).toBe(0.05);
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
            quota: 150,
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
