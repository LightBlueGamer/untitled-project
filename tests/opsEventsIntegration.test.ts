import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import pg from "pg";
import * as webPush from "web-push";

const mocks = vi.hoisted(() => ({ pool: null as pg.Pool | null }));
vi.mock("web-push", async importOriginal => ({ ...await importOriginal<typeof import("web-push")>(), sendNotification: vi.fn() }));
vi.mock("../src/core/database.js", () => ({
    getPool: () => {
        if (!mocks.pool) throw new Error("Test database is not initialized");
        return mocks.pool;
    },
}));

import { runMigrations } from "../src/core/migrations.js";
import { migrations } from "../src/migrations/index.js";
import { pruneOpsEvents, recordOpsEvent, tickOpsPush } from "../src/core/opsEvents.js";
import opsRouter from "../src/api/ops.js";

const databaseUrl = process.env.TEST_POSTGRES_URL;
const integration = databaseUrl ? describe : describe.skip;

integration("ops events on PostgreSQL", () => {
    const schema = `test_ops_events_${process.pid}_${Date.now()}`;
    let admin: pg.Pool;
    let server: Server;
    let url: string;
    const send = vi.mocked(webPush.sendNotification);
    const subscription = (endpoint: string) => ({ endpoint, keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" } });
    const events = async () => (await mocks.pool!.query("SELECT kind, level, push, pushed_at FROM ops_events ORDER BY id")).rows;
    const call = async (method: string, path: string, body?: object) => {
        const response = await fetch(`${url}${path}`, {
            method,
            headers: body ? { "Content-Type": "application/json" } : undefined,
            body: body ? JSON.stringify(body) : undefined,
        });
        return { status: response.status, data: await response.json() };
    };

    beforeAll(async () => {
        const keys = webPush.generateVAPIDKeys();
        process.env.WEB_PUSH_PUBLIC_KEY = keys.publicKey;
        process.env.WEB_PUSH_PRIVATE_KEY = keys.privateKey;
        process.env.WEB_PUSH_SUBJECT = "mailto:test@example.com";
        admin = new pg.Pool({ connectionString: databaseUrl });
        await admin.query(`CREATE SCHEMA ${schema}`);
        mocks.pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
        await mocks.pool.query("CREATE TABLE companion_instances (id BIGINT PRIMARY KEY)");
        await runMigrations(mocks.pool, migrations);
        const app = express();
        app.use((_request, response, next) => { response.locals.userId = "dev"; next(); });
        app.use("/api/ops", express.json(), opsRouter);
        await new Promise<void>(resolve => { server = app.listen(0, "127.0.0.1", () => resolve()); });
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("No test server address");
        url = `http://127.0.0.1:${address.port}`;
    });

    beforeEach(async () => {
        send.mockReset();
        send.mockResolvedValue({ statusCode: 201, body: "", headers: {} });
        await mocks.pool!.query("TRUNCATE ops_events, ops_push_subscriptions");
    });

    afterAll(async () => {
        delete process.env.WEB_PUSH_PUBLIC_KEY;
        delete process.env.WEB_PUSH_PRIVATE_KEY;
        delete process.env.WEB_PUSH_SUBJECT;
        await new Promise(resolve => server?.close(resolve));
        await mocks.pool?.end();
        await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await admin.end();
    });

    test("pushes only errors, server joins, votes and tests", async () => {
        await recordOpsEvent({ source: "backup", kind: "backup_start", title: "Backup started" });
        await recordOpsEvent({ source: "backup", kind: "backup_failed", level: "error", title: "Backup failed in test" });
        await recordOpsEvent({ source: "bot", kind: "guild_join", title: "Added to Test" });
        await recordOpsEvent({ source: "api", kind: "vote", title: "New vote" });
        await recordOpsEvent({ source: "bot", kind: "guild_leave", title: "Removed from Test" });
        expect((await events()).map(row => [row.kind, row.push])).toEqual([
            ["backup_start", false], ["backup_failed", true], ["guild_join", true], ["vote", true], ["guild_leave", false],
        ]);

        await mocks.pool!.query("INSERT INTO ops_push_subscriptions (endpoint,user_id,p256dh,auth) VALUES ('https://push.example/a','dev',$1,$2)",
            [subscription("").keys.p256dh, subscription("").keys.auth]);
        await tickOpsPush();
        expect(send).toHaveBeenCalledTimes(3);
        expect(JSON.parse(String(send.mock.calls[0][1]))).toMatchObject({ title: "Error: Backup failed in test", url: "/ops" });
        expect((await events()).filter(row => row.push).every(row => row.pushed_at)).toBe(true);
        expect((await events()).filter(row => !row.push).every(row => !row.pushed_at)).toBe(true);

        await tickOpsPush();
        expect(send).toHaveBeenCalledTimes(3);
    });

    test("marks events as handled without subscriptions and skips stale ones", async () => {
        await recordOpsEvent({ source: "api", kind: "vote", title: "Nobody listening" });
        await tickOpsPush();
        expect(send).not.toHaveBeenCalled();
        expect((await events())[0].pushed_at).not.toBeNull();

        await mocks.pool!.query("INSERT INTO ops_push_subscriptions (endpoint,user_id,p256dh,auth) VALUES ('https://push.example/a','dev','k','a')");
        await mocks.pool!.query("INSERT INTO ops_events (source,kind,title,created_at) VALUES ('api','vote','Old vote',now() - interval '7 hours')");
        await tickOpsPush();
        expect(send).not.toHaveBeenCalled();
    });

    test("removes expired subscriptions and reports other delivery failures", async () => {
        await mocks.pool!.query(`INSERT INTO ops_push_subscriptions (endpoint,user_id,p256dh,auth)
            VALUES ('https://push.example/gone','dev','k','a'), ('https://push.example/flaky','dev','k','a')`);
        send.mockImplementation(async target => {
            if (target.endpoint.endsWith("/gone")) throw new webPush.WebPushError("Gone", 410, {}, "", target.endpoint);
            throw new Error("network down");
        });
        await recordOpsEvent({ source: "bot", kind: "guild_join", title: "Added to Flaky" });
        await expect(tickOpsPush()).rejects.toThrow("Failed to deliver ops alerts");
        expect((await mocks.pool!.query("SELECT endpoint FROM ops_push_subscriptions")).rows).toEqual([{ endpoint: "https://push.example/flaky" }]);
        expect((await events())[0].pushed_at).not.toBeNull();
    });

    test("serves the feed and manages subscriptions through the API", async () => {
        await recordOpsEvent({ source: "backup", kind: "backup_ok", title: "Backup finished" });
        await recordOpsEvent({ source: "api", kind: "api_error", level: "error", title: "GET /api/x failed" });

        const all = await call("GET", "/api/ops/events");
        expect(all.status).toBe(200);
        expect(all.data.events.map((event: { kind: string }) => event.kind)).toEqual(["api_error", "backup_ok"]);
        expect(all.data.lastBackup.kind).toBe("backup_ok");
        expect(all.data.errors24h).toBe(1);
        const errors = await call("GET", "/api/ops/events?level=error");
        expect(errors.data.events.map((event: { kind: string }) => event.kind)).toEqual(["api_error"]);
        const older = await call("GET", `/api/ops/events?before=${all.data.events[0].id}`);
        expect(older.data.events.map((event: { kind: string }) => event.kind)).toEqual(["backup_ok"]);

        expect((await call("POST", "/api/ops/push/subscribe", { endpoint: "https://fcm.googleapis.com/fcm/send/ops-test" })).status).toBe(400);
        expect((await call("POST", "/api/ops/push/subscribe", subscription("https://fcm.googleapis.com/fcm/send/ops-test"))).status).toBe(200);
        expect((await call("GET", "/api/ops/push")).data.endpoints).toEqual(["https://fcm.googleapis.com/fcm/send/ops-test"]);
        expect((await call("POST", "/api/ops/push/unsubscribe", { endpoint: "https://fcm.googleapis.com/fcm/send/ops-test" })).status).toBe(200);
        expect((await call("GET", "/api/ops/push")).data.endpoints).toEqual([]);

        expect((await call("POST", "/api/ops/test", {})).status).toBe(200);
        expect((await events()).at(-1)).toMatchObject({ kind: "test", push: true });
    });

    test("prunes events older than 90 days", async () => {
        await mocks.pool!.query("INSERT INTO ops_events (source,kind,title,created_at) VALUES ('api','api_start','Old',now() - interval '91 days'), ('api','api_start','New',now())");
        await pruneOpsEvents();
        expect((await mocks.pool!.query("SELECT title FROM ops_events")).rows).toEqual([{ title: "New" }]);
    });
});
