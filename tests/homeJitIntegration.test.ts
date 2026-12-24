import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import express from "express";
import { Client } from "pg";
import { expect, test, vi } from "vitest";
import { notDeletedPlayer } from "../src/game/players/deletedPlayers.js";

const mocks = vi.hoisted(() => ({ connect: vi.fn(), get: vi.fn() }));
vi.mock("../src/core/database.js", () => ({
    getPool: () => ({ connect: mocks.connect }),
    getCache: () => ({ get: mocks.get }),
}));

const databaseUrl = process.env.HOME_TEST_DATABASE_URL;

test.skipIf(!databaseUrl)("homepage totals match JIT-on results and restore the setting after errors and success", async () => {
    const client = new Client({ connectionString: databaseUrl });
    await client.connect();
    let server: Server | undefined;
    try {
        await client.query("CREATE TEMP TABLE players (id TEXT PRIMARY KEY, data JSONB NOT NULL)");
        for (const [id, data] of [
            ["a", { name: "Alpha", prestige: 0, level: 3, experience: 42, balance: 100, totalExperience: 1 }],
            ["b", { name: "Beta", prestige: 1, level: 2, experience: 5, balance: 40, totalExperience: 123456 }],
            ["c", {}],
            ["d", { name: "Delta", prestige: 1, level: 2, experience: 5, balance: 40 }],
        ] as const) {
            await client.query("INSERT INTO players (id, data) VALUES ($1, $2::jsonb)", [id, JSON.stringify(data)]);
        }
        await client.query("SET jit = on");
        const source = await readFile("src/api/routes/home.ts", "utf8");
        const sql = source.match(/client\.query<HomeStatsRow>\(`([\s\S]*?)`\)/)?.[1];
        if (!sql) throw new Error("Homepage statistics query not found");
        const expected = (await client.query(sql.replace(/\$\{notDeletedPlayer\((?:"([^"]+)")?\)\}/g, (_match, column) => notDeletedPlayer(column)))).rows[0];
        mocks.connect.mockResolvedValue({ query: client.query.bind(client), release: vi.fn() });
        mocks.get.mockResolvedValue(null);
        const { default: router } = await import("../src/api/routes/home.js");
        const app = express();
        app.use("/api/home", router);
        server = app.listen(0, "127.0.0.1");
        await new Promise<void>(resolve => server!.once("listening", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing test server address");
        const url = `http://127.0.0.1:${address.port}/api/home`;
        await client.query("ALTER TABLE players RENAME TO players_unavailable");
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            const failed = await fetch(url);
            expect(failed.status).toBe(500);
            expect(log).toHaveBeenCalled();
            expect((await client.query("SHOW jit")).rows[0].jit).toBe("on");
        } finally {
            log.mockRestore();
        }
        await client.query("ALTER TABLE players_unavailable RENAME TO players");
        const response = await fetch(url);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
            totalBalance: expected.total_balance,
            totalExperience: expected.total_experience,
            topPlayers: expected.top_players,
        });
        expect((await client.query("SHOW jit")).rows[0].jit).toBe("on");
    } finally {
        if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
        await client.end();
    }
}, 30_000);
