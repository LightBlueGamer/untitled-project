import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const mocks = vi.hoisted(() => ({
    enabled: true,
    query: vi.fn(),
    invalidate: vi.fn(),
    names: [] as string[],
}));
vi.mock("../src/web/auth.js", async importOriginal => {
    const actual = await importOriginal<typeof import("../src/web/auth.js")>();
    return {
        ...actual,
        loadSession: async (cookie?: string) => cookie ? { id: cookie, username: cookie } : null,
    };
});
vi.mock("../src/core/database.js", () => ({
    getPool: () => ({ query: mocks.query, connect: async () => ({ query: mocks.query, release: () => undefined }) }),
    getCache: () => ({}),
}));
vi.mock("../src/classes/Player.js", () => ({
    default: {
        findById: vi.fn(async () => ({ balance: 10000, casinoPayoutMultiplier: 1 })),
        invalidate: mocks.invalidate,
    },
}));

import casinoRouter from "../src/api/casino.js";
import { startLobbyLoop, stopLobbyLoop } from "../src/api/lobbies.js";
import * as pokerBot from "../src/game/casino/pokerBot.js";

let server: Server;
let url: string;
const originalDeveloperId = process.env.DEVELOPER_ID;

async function request(user: string, path: string, body?: object) {
    const response = await fetch(`${url}/lobbies${path}`, {
        method: body ? "POST" : "GET",
        headers: { cookie: user, "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json();
    expect(response.status, JSON.stringify(data)).toBe(200);
    return data;
}

beforeAll(async () => {
    process.env.DEVELOPER_ID = "developer";
    startLobbyLoop();
    const app = express();
    app.use(express.json(), casinoRouter);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    url = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
    await stopLobbyLoop();
    if (originalDeveloperId === undefined) delete process.env.DEVELOPER_ID;
    else process.env.DEVELOPER_ID = originalDeveloperId;
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});
beforeEach(() => {
    mocks.enabled = true;
    mocks.names = [];
    mocks.invalidate.mockReset().mockResolvedValue(undefined);
    mocks.query.mockReset().mockImplementation(async (sql: string, params: unknown[]) => {
        if (sql.includes("debug_settings")) return { rows: [], rowCount: mocks.enabled ? 0 : 1 };
        if (sql.includes("SELECT name FROM")) return { rows: mocks.names.map(name => ({ name })), rowCount: mocks.names.length };
        if (sql.includes("SELECT data->>'name'")) return { rows: [{ name: params[0] }], rowCount: 1 };
        if (sql.includes("UPDATE players")) return { rows: [{ balance: "9800" }], rowCount: 1 };
        return { rows: [], rowCount: 1 };
    });
});

describe("developer poker view", () => {
    test("coalesces overlapping saves and batches changed lobbies", async () => {
        const query = mocks.query.getMockImplementation()!;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        let blocked = false;
        mocks.query.mockImplementation(async (sql: string, params: unknown[]) => {
            if (sql.includes("INSERT INTO casino_lobbies") && !blocked) {
                blocked = true;
                await gate;
            }
            return query(sql, params);
        });
        const create = (user: string) => request(user, "", { game: "poker", bet: 200, maxPlayers: 2, bots: 0 });
        const first = create("batch-first");
        await vi.waitFor(() => expect(blocked).toBe(true));
        const second = create("batch-second");
        const third = create("batch-third");
        await vi.waitFor(() => {
            const balanceUpdates = mocks.query.mock.calls.filter(([sql]: [string]) => sql.includes("UPDATE players"));
            expect(balanceUpdates.length).toBeGreaterThanOrEqual(3);
        });
        await new Promise(resolve => setTimeout(resolve, 50));
        release();
        const created = await Promise.all([first, second, third]);
        const ids = created.map(result => result.lobby.id);
        const batches = mocks.query.mock.calls
            .filter(([sql]: [string]) => sql.includes("INSERT INTO casino_lobbies"))
            .map(([, params]: [string, unknown[]]) => params[0] as string[]);
        expect(batches.some((batch: string[]) => batch.includes(ids[1]) && batch.includes(ids[2]))).toBe(true);
        await Promise.all(ids.map((id: string, index: number) =>
            request(["batch-first", "batch-second", "batch-third"][index], `/${id}/leave`, {})));
    });

    test("retries lobby snapshots after a failed batch", async () => {
        const query = mocks.query.getMockImplementation()!;
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        let failed = false;
        mocks.query.mockImplementation(async (sql: string, params: unknown[]) => {
            if (sql.includes("INSERT INTO casino_lobbies") && !failed) {
                failed = true;
                throw new Error("database unavailable");
            }
            return query(sql, params);
        });
        const created = await request("batch-retry", "", { game: "poker", bet: 200, maxPlayers: 2, bots: 0 });
        try {
            await vi.waitFor(() => {
                const attempts = mocks.query.mock.calls.filter(([sql, params]: [string, unknown[]]) =>
                    sql.includes("INSERT INTO casino_lobbies") && (params[0] as string[]).includes(created.lobby.id));
                expect(attempts.length).toBeGreaterThanOrEqual(2);
            });
            expect(log).toHaveBeenCalledWith("Saving lobbies failed:", expect.any(Error));
        } finally {
            log.mockRestore();
            await request("batch-retry", `/${created.lobby.id}/leave`, {});
        }
    });

    test("reveals private hands and the real upcoming board only to the enabled developer", async () => {
        const created = await request("developer", "", { game: "poker", bet: 200, maxPlayers: 2, bots: 0 });
        const id: string = created.lobby.id;
        await request("opponent", `/${id}/join`, {});
        const started = (await request("developer", `/${id}/start`, {})).lobby;
        expect(started.poker.active).toBe(true);
        const opponentHand = started.poker.seats.find((seat: { id: string }) => seat.id === "opponent").hole;
        expect(opponentHand).toHaveLength(2);
        expect(started.poker.upcomingCommunity).toHaveLength(5);
        expect(started.poker.predictedWinners.length).toBeGreaterThan(0);
        for (const seat of started.poker.seats) {
            expect(seat.currentHand).toMatch(/^(High card|Pair)$/);
            expect(seat.equity).toBeGreaterThanOrEqual(0);
            expect(seat.equity).toBeLessThanOrEqual(100);
        }
        const prediction = started.poker.upcomingCommunity;
        const opponent = (await request("opponent", `/${id}`)).lobby;
        expect(opponent.poker).not.toHaveProperty("upcomingCommunity");
        expect(opponent.poker).not.toHaveProperty("predictedWinners");
        expect(opponent.poker.seats.find((seat: { id: string }) => seat.id === "developer")).not.toHaveProperty("currentHand");
        expect(opponent.poker.seats.every((seat: object) => !("equity" in seat))).toBe(true);
        expect(opponent.poker.seats.find((seat: { id: string }) => seat.id === "opponent").currentHand).toBeDefined();
        expect(opponent.poker.seats.find((seat: { id: string }) => seat.id === "developer").hole).toEqual([]);
        expect(opponent.poker.myHole).toEqual(opponentHand);
        expect((await request("developer", "/mine")).lobby.poker.upcomingCommunity).toEqual(prediction);
        expect((await request("developer", "/mine")).lobby.poker.seats.map((seat: { equity: number }) => seat.equity))
            .toEqual(started.poker.seats.map((seat: { equity: number }) => seat.equity));

        mocks.enabled = false;
        const hidden = (await request("developer", `/${id}`)).lobby;
        expect(hidden.poker).not.toHaveProperty("upcomingCommunity");
        expect(hidden.poker).not.toHaveProperty("predictedWinners");
        expect(hidden.poker.seats.every((seat: object) => !("equity" in seat))).toBe(true);
        expect(hidden.poker.seats.find((seat: { id: string }) => seat.id === "opponent").hole).toEqual([]);
        mocks.enabled = true;

        let current = (await request("developer", `/${id}`)).lobby;
        for (let i = 0; i < 4 && current.poker.community.length === 0; i++) {
            const turn = current.poker.turnId;
            current = (await request(turn, `/${id}/action`, { action: "call" })).lobby;
        }
        const actual = (await request("developer", `/${id}`)).lobby;
        expect(actual.poker.community).toEqual(prediction.slice(0, 3));
        expect(actual.poker.upcomingCommunity).toEqual(prediction.slice(3));
        current = actual;
        for (let i = 0; i < 10 && current.poker.community.length < 5; i++) {
            await request(current.poker.turnId, `/${id}/action`, { action: "call" });
            current = (await request("developer", `/${id}`)).lobby;
            expect(current.poker.community).toEqual(prediction.slice(0, current.poker.community.length));
            expect(current.poker.upcomingCommunity).toEqual(prediction.slice(current.poker.community.length));
        }
        expect(current.poker.community).toEqual(prediction);
        expect((await fetch(`${url}/lobbies/${id}`, { headers: { cookie: "stranger" } })).status).toBe(404);
        await request("developer", `/${id}/leave`, {});
        await request("opponent", `/${id}/leave`, {});
    });

    test("shows bot hands in solo poker and does not add previews to Pass the Bills", async () => {
        mocks.names = ["Other player"];
        const solo = (await request("developer", "", { game: "poker", bet: 200, maxPlayers: 2, bots: 1 })).lobby;
        expect(solo.poker.seats.find((seat: { bot: boolean }) => seat.bot).hole).toHaveLength(2);
        expect(solo.poker.seats.find((seat: { bot: boolean }) => seat.bot).name).toBe("Other player 🤖");
        expect(solo.poker.seats.find((seat: { bot: boolean }) => seat.bot).botStyle).toBeDefined();
        expect(solo).not.toHaveProperty("botDifficulty");
        expect(solo.poker.upcomingCommunity).toHaveLength(5);
        mocks.enabled = false;
        const hidden = (await request("developer", `/${solo.id}`)).lobby;
        expect(hidden.poker.seats.find((seat: { bot: boolean }) => seat.bot)).not.toHaveProperty("botStyle");
        await request("developer", `/${solo.id}/leave`, {});
        const bills = (await request("developer", "", { game: "bills", bet: 10, maxPlayers: 2, bots: 0 })).lobby;
        expect(bills).not.toHaveProperty("poker");
        expect(bills.bills).not.toHaveProperty("upcomingCommunity");
        await request("developer", `/${bills.id}/leave`, {});
    });

    test("uses fallback bot names when player names are unavailable", async () => {
        const solo = (await request("developer", "", { game: "poker", bet: 200, maxPlayers: 3, bots: 2 })).lobby;
        const bots = solo.poker.seats.filter((seat: { bot: boolean }) => seat.bot);
        expect(bots).toHaveLength(2);
        expect(bots.every((seat: { name: string }) => seat.name.endsWith(" 🤖"))).toBe(true);
        expect(new Set(bots.map((seat: { name: string }) => seat.name)).size).toBe(2);
        const query = mocks.query.mock.calls.find(([sql]: [string]) => sql.includes("SELECT name FROM"));
        expect(query?.[1]).toEqual(["developer", 2, "developer"]);
        await request("developer", `/${solo.id}/leave`, {});
    });

    test("hides bot styles and cards from ordinary players", async () => {
        const solo = (await request("player", "", { game: "poker", bet: 200, maxPlayers: 4, bots: 3 })).lobby;
        expect(solo).not.toHaveProperty("botDifficulty");
        const bots = solo.poker.seats.filter((seat: { bot: boolean }) => seat.bot);
        expect(bots.every((seat: object) => !("botStyle" in seat))).toBe(true);
        expect(bots.every((seat: { hole: unknown[] }) => seat.hole.length === 0)).toBe(true);
        await request("player", `/${solo.id}/leave`, {});
    });

    test("records public poker action sounds, but not rejected actions", async () => {
        const created = (await request("one", "", { game: "poker", bet: 200, maxPlayers: 2, bots: 0 })).lobby;
        await request("two", `/${created.id}/join`, {});
        let lobby = (await request("one", `/${created.id}/start`, {})).lobby;
        expect(lobby.poker.actionSounds.map((entry: { move: string }) => entry.move)).toEqual(["blind", "blind"]);
        const invalid = await fetch(`${url}/lobbies/${created.id}/action`, {
            method: "POST",
            headers: { cookie: "one", "Content-Type": "application/json" },
            body: JSON.stringify({ action: "raise", to: 21 }),
        });
        expect(invalid.status).toBe(400);
        expect((await request("one", `/${created.id}`)).lobby.poker.actionSounds).toEqual(lobby.poker.actionSounds);
        await request("one", `/${created.id}/action`, { action: "call" });
        await request("two", `/${created.id}/action`, { action: "call" });
        await request("two", `/${created.id}/action`, { action: "call" });
        lobby = (await request("one", `/${created.id}/action`, { action: "raise", to: 180 })).lobby;
        expect(lobby.poker.actionSounds.at(-1)).toEqual({ seq: 6, move: "raise", allIn: true });
        lobby = (await request("two", `/${created.id}/action`, { action: "fold" })).lobby;
        expect(lobby.poker.actionSounds.map((entry: { move: string }) => entry.move))
            .toEqual(["blind", "blind", "call", "check", "check", "raise", "fold"]);
        expect(lobby.poker.actionSounds.at(-1)).toEqual({ seq: 7, move: "fold", allIn: false });
        await request("one", `/${created.id}/leave`, {});
        await request("two", `/${created.id}/leave`, {});
    });

    test("passes only the acting bot's cards and public information to its decision", async () => {
        const inputs: pokerBot.PokerBotSituation[] = [];
        const spy = vi.spyOn(pokerBot, "decidePokerBot").mockImplementation(input => {
            inputs.push(structuredClone(input));
            return { action: "call", to: null };
        });
        const solo = (await request("player", "", { game: "poker", bet: 2200, maxPlayers: 2, bots: 1 })).lobby;
        try {
            expect(solo.poker.turnId).toBe("player");
            await request("player", `/${solo.id}/action`, { action: "call" });
            await vi.waitFor(() => expect(inputs.some(input => input.bigBlind === 220)).toBe(true), { timeout: 5000, interval: 100 });
            const input = inputs.find(input => input.bigBlind === 220)!;
            expect(Object.keys(input).sort()).toEqual([
                "bet", "bigBlind", "board", "canRaise", "chips", "currentBet", "hole", "maxTo",
                "minRaise", "opponents", "position", "pot", "street", "style", "temperament", "toCall", "totalChips",
            ].sort());
            expect(input.hole).toHaveLength(2);
            expect(input.board).toEqual([]);
            expect(input.opponents).toHaveLength(1);
            expect(input.opponents[0].observations).toEqual([
                { street: "preflop", move: "call", facing: true, large: false },
            ]);
            await vi.waitFor(async () => {
                const current = (await request("player", `/${solo.id}`)).lobby;
                expect(current.poker.stage).toBe("flop");
                expect(current.poker.turnId).toBe("player");
            }, { timeout: 5000, interval: 100 });
            await request("player", `/${solo.id}/action`, { action: "fold" });
            await vi.waitFor(() => {
                const saves = mocks.query.mock.calls.filter(([sql, params]: [string, unknown[]]) =>
                    sql.includes("INSERT INTO casino_lobbies") && (params[0] as string[]).includes(solo.id));
                expect(saves.length).toBeGreaterThan(0);
                const params = saves[saves.length - 1][1];
                const last = JSON.parse(params[1][params[0].indexOf(solo.id)]);
                expect(last.poker.active).toBe(false);
                expect(last.poker).not.toHaveProperty("observations");
            }, { timeout: 5000, interval: 100 });
        } finally {
            spy.mockRestore();
            await request("player", `/${solo.id}/leave`, {});
        }
    });
});
