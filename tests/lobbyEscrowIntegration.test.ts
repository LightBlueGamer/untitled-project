import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import pg from "pg";

const mocks = vi.hoisted(() => ({ pool: null as pg.Pool | null }));
vi.mock("../src/core/database.js", () => ({
    getPool: () => {
        if (!mocks.pool) throw new Error("Test database is not initialized");
        return mocks.pool;
    },
    getCache: () => ({}),
}));
vi.mock("../src/web/auth.js", async importOriginal => ({
    ...await importOriginal<typeof import("../src/web/auth.js")>(),
    loadSession: async (cookie?: string) => cookie ? { id: cookie, username: cookie } : null,
}));
vi.mock("../src/web/debugSettings.js", () => ({
    debugLog: () => undefined,
    isCasinoViewEnabled: async () => false,
}));
vi.mock("../src/classes/Player.js", () => ({
    default: { findById: vi.fn(async () => null), invalidate: vi.fn(async () => undefined) },
}));

import accountDeletionSql from "../src/migrations/0007_account_deletion.js";
import casinoRouter from "../src/api/casino.js";
import { restoreLobbies, stopLobbyLoop } from "../src/api/lobbies.js";

const databaseUrl = process.env.TEST_POSTGRES_URL;
const integration = databaseUrl ? describe : describe.skip;

integration("casino lobby money on PostgreSQL", () => {
    const schema = `test_lobby_escrow_${process.pid}_${Date.now()}`;
    let admin: pg.Pool;
    let server: Server;
    let url: string;

    const balance = async (id: string) =>
        Number((await mocks.pool!.query("SELECT data->>'balance' AS balance FROM players WHERE id = $1", [id])).rows[0].balance);
    const escrowRows = async () => (await mocks.pool!.query("SELECT lobby_id, user_id, amount FROM casino_lobby_escrow")).rows;
    const savedLobby = async (id: string) =>
        (await mocks.pool!.query("SELECT 1 FROM casino_lobbies WHERE id = $1", [id])).rowCount === 1;
    const post = async (user: string, path: string, body: object) => {
        const response = await fetch(`${url}/lobbies${path}`, {
            method: "POST",
            headers: { cookie: user, "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });
        const data = await response.json();
        expect(response.status, JSON.stringify(data)).toBe(200);
        return data;
    };

    beforeAll(async () => {
        admin = new pg.Pool({ connectionString: databaseUrl });
        await admin.query(`CREATE SCHEMA ${schema}`);
        mocks.pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
        await mocks.pool.query("CREATE TABLE players (id TEXT PRIMARY KEY, data JSONB NOT NULL DEFAULT '{}'::jsonb)");
        await mocks.pool.query("CREATE TABLE casino_lobbies (id TEXT PRIMARY KEY, data JSONB NOT NULL)");
        await mocks.pool.query(`CREATE TABLE casino_lobby_escrow (
            lobby_id TEXT NOT NULL, user_id TEXT NOT NULL, amount NUMERIC NOT NULL CHECK (amount > 0),
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (lobby_id, user_id))`);
        await mocks.pool.query(`CREATE TABLE casino_bets (
            user_id TEXT NOT NULL, game TEXT NOT NULL, bet BIGINT NOT NULL, payout BIGINT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
        await mocks.pool.query("CREATE TABLE companion_instances (id BIGINT PRIMARY KEY)");
        await mocks.pool.query(accountDeletionSql);
        await mocks.pool.query(`INSERT INTO players (id, data) VALUES
            ('host', '{"name":"Host","balance":10000}'),
            ('crashed', '{"name":"Crashed","balance":10000}')`);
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
        await new Promise<void>(resolve => server?.close(() => resolve()));
        await mocks.pool?.end();
        await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await admin?.end();
    });

    test("charges the entry fee and saves the seat together, and pays out exactly once after a failed save", async () => {
        const created = await post("host", "", { game: "bills", bet: 100, maxPlayers: 4 });
        const id: string = created.lobby.id;
        const stake = 10000 - created.balance;
        expect(stake).toBeGreaterThan(0);
        expect(await balance("host")).toBe(10000 - stake);
        expect(await savedLobby(id)).toBe(true);
        expect(await escrowRows()).toEqual([]);

        await mocks.pool!.query(`CREATE TABLE fail_once (armed BOOLEAN NOT NULL)`);
        await mocks.pool!.query(`INSERT INTO fail_once VALUES (true)`);
        await mocks.pool!.query(`CREATE FUNCTION fail_lobby_delete() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                IF (SELECT armed FROM fail_once) THEN
                    RAISE EXCEPTION 'simulated failure while saving lobbies';
                END IF;
                RETURN OLD;
            END $$`);
        await mocks.pool!.query(`CREATE TRIGGER fail_lobby_delete BEFORE DELETE ON casino_lobbies
            FOR EACH ROW EXECUTE FUNCTION fail_lobby_delete()`);
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            await post("host", `/${id}/leave`, {});
            await vi.waitFor(() => expect(log).toHaveBeenCalledWith("Saving lobbies failed:", expect.any(Error)));
            expect(await balance("host")).toBe(10000 - stake);
            expect(await savedLobby(id)).toBe(true);

            await mocks.pool!.query(`UPDATE fail_once SET armed = false`);
            await stopLobbyLoop();
            expect(await balance("host")).toBe(10000);
            expect(await savedLobby(id)).toBe(false);

            await stopLobbyLoop();
            expect(await balance("host")).toBe(10000);
        } finally {
            log.mockRestore();
        }
    });

    test("refunds an entry fee that was charged right before a crash", async () => {
        await mocks.pool!.query(`UPDATE players SET data = jsonb_set(data, '{balance}', '9500') WHERE id = 'crashed'`);
        await mocks.pool!.query(`INSERT INTO casino_lobby_escrow (lobby_id, user_id, amount) VALUES ('lost-lobby', 'crashed', 500)`);

        await restoreLobbies();

        expect(await balance("crashed")).toBe(10000);
        expect(await escrowRows()).toEqual([]);
    });
});
