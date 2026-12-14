import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const mocks = vi.hoisted(() => ({
    query: vi.fn(),
    stats: vi.fn(),
    release: vi.fn(),
    get: vi.fn(),
}));
vi.mock("../src/core/database.js", () => ({
    getPool: () => ({ connect: async () => ({ query: mocks.query, release: mocks.release }) }),
    getCache: () => ({ get: mocks.get }),
}));

let server: Server;
let url: string;

beforeEach(async () => {
    vi.resetModules();
    mocks.stats.mockReset().mockResolvedValue({ rows: [{
        total_balance: "987654321012345678",
        total_experience: "1234567890123456789",
        top_players: [{ id: "1", name: "<Adventurer>", prestige: 3, level: 20, balance: "999999999999999999" }],
    }] });
    mocks.query.mockReset().mockImplementation((sql: string) =>
        sql.includes("WITH totals AS") ? mocks.stats(sql) : Promise.resolve({ rows: [] }));
    mocks.release.mockReset();
    mocks.get.mockReset().mockResolvedValue(JSON.stringify({
        guildCount: 12, uniqueUsers: 345, updatedAt: new Date().toISOString(),
    }));
    const { default: router } = await import("../src/api/routes/home.js");
    const app = express();
    app.use("/api/home", router);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    url = `http://127.0.0.1:${address.port}/api/home`;
});

afterEach(async () => {
    vi.restoreAllMocks();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

describe("homepage statistics API", () => {
    test("returns player totals, top players, fresh Discord stats, and a bot invite", async () => {
        process.env.DISCORD_CLIENT_ID = "client id";
        const response = await fetch(url);
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.json()).toEqual({
            guildCount: 12,
            uniqueUsers: 345,
            discordStatsUpdatedAt: expect.any(String),
            totalBalance: "987654321012345678",
            totalExperience: "1234567890123456789",
            topPlayers: [{ id: "1", name: "<Adventurer>", prestige: 3, level: 20, balance: "999999999999999999" }],
            inviteUrl: "https://discord.com/oauth2/authorize?client_id=client%20id&scope=bot%20applications.commands&permissions=268520448",
            userInstallUrl: "https://discord.com/oauth2/authorize?client_id=client%20id&scope=applications.commands&integration_type=1",
        });
        expect(mocks.query.mock.calls.map(([sql]: [string]) => sql.includes("WITH totals AS") ? "statistics" : sql))
            .toEqual(["BEGIN READ ONLY", "SET LOCAL jit = off", "statistics", "COMMIT"]);
        expect(mocks.release).toHaveBeenCalledWith(false);
        delete process.env.DISCORD_CLIENT_ID;
    });

    test("marks stale server membership totals unavailable", async () => {
        mocks.get.mockResolvedValue(JSON.stringify({
            guildCount: 12, uniqueUsers: 345, updatedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
        }));
        const response = await fetch(url);
        const data = await response.json();
        expect(data.guildCount).toBeNull();
        expect(data.uniqueUsers).toBeNull();
        expect(data.discordStatsUpdatedAt).toBeNull();
    });

    test("reuses player totals for ten seconds but reads Discord stats each time", async () => {
        let now = Date.now();
        vi.spyOn(Date, "now").mockImplementation(() => now);
        const first = await (await fetch(url)).json();
        mocks.stats.mockResolvedValue({ rows: [{ total_balance: "42", total_experience: "7", top_players: [] }] });
        mocks.get.mockResolvedValue(JSON.stringify({ guildCount: 99, uniqueUsers: 1, updatedAt: new Date().toISOString() }));
        now += 9_999;
        const cached = await (await fetch(url)).json();
        expect(cached.totalBalance).toBe(first.totalBalance);
        expect(cached.guildCount).toBe(99);
        expect(mocks.stats).toHaveBeenCalledTimes(1);
        expect(mocks.get).toHaveBeenCalledTimes(2);
        now++;
        expect((await (await fetch(url)).json()).totalBalance).toBe("42");
        expect(mocks.stats).toHaveBeenCalledTimes(2);
    });

    test("coalesces concurrent statistics queries and retries failures", async () => {
        let finish!: (value: object) => void;
        mocks.stats.mockReset().mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
            .mockRejectedValueOnce(new Error("database unavailable"))
            .mockResolvedValueOnce({ rows: [{ total_balance: "1", total_experience: "2", top_players: [] }] });
        const first = fetch(url);
        const second = fetch(url);
        await vi.waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));
        await vi.waitFor(() => expect(mocks.stats).toHaveBeenCalledTimes(1));
        finish({ rows: [{ total_balance: "1", total_experience: "2", top_players: [] }] });
        expect((await Promise.all([first, second])).map(response => response.status)).toEqual([200, 200]);
        const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10_001);
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        expect((await fetch(url)).status).toBe(500);
        expect(error).toHaveBeenCalled();
        expect((await fetch(url)).status).toBe(200);
        expect(mocks.stats).toHaveBeenCalledTimes(3);
        expect(mocks.query).toHaveBeenCalledWith("ROLLBACK");
        expect(mocks.release).toHaveBeenCalledTimes(3);
        clock.mockRestore();
    });

    test("discards the database client if rollback fails", async () => {
        mocks.stats.mockRejectedValueOnce(new Error("query failed"));
        mocks.query.mockImplementation((sql: string) => {
            if (sql === "ROLLBACK") return Promise.reject(new Error("rollback failed"));
            return sql.includes("WITH totals AS") ? mocks.stats(sql) : Promise.resolve({ rows: [] });
        });
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        expect((await fetch(url)).status).toBe(500);
        expect(mocks.release).toHaveBeenCalledWith(true);
        expect(error).toHaveBeenCalledWith("Failed to fetch homepage statistics:", expect.any(AggregateError));
        expect((await fetch(url)).status).toBe(200);
    });
});
