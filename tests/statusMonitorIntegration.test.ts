import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import pg from "pg";

const mocks = vi.hoisted(() => ({ pool: null as pg.Pool | null, heartbeat: null as string | null, cacheUp: true }));
vi.mock("../src/core/database.js", () => ({
    getPool: () => {
        if (!mocks.pool) throw new Error("Test database is not initialized");
        return mocks.pool;
    },
    getCache: () => ({
        ping: async () => { if (!mocks.cacheUp) throw new Error("down"); return "PONG"; },
        get: async () => mocks.heartbeat,
    }),
}));

import { runMigrations } from "../src/core/migrations.js";
import { migrations } from "../src/migrations/index.js";
import { checkBackupWatchdog, statusReport, tickStatusMonitor, type Probes } from "../src/core/statusMonitor.js";

const databaseUrl = process.env.TEST_POSTGRES_URL;
const integration = databaseUrl ? describe : describe.skip;
const minute = 60_000;
const start = Date.UTC(2026, 11, 23, 12, 0, 30);

integration("status monitor on PostgreSQL", () => {
    const schema = `test_status_monitor_${process.pid}_${Date.now()}`;
    let admin: pg.Pool;
    const probes = (bot: boolean | null): () => Promise<Probes> => async () => ({ website: true, bot, database: true, cache: true });
    const minutes = async () => (await mocks.pool!.query(
        "SELECT component, day::text AS day, up_minutes, down_minutes FROM status_daily ORDER BY component, day")).rows;
    const events = async () => (await mocks.pool!.query("SELECT kind, level, title, body FROM ops_events ORDER BY ops_events.id")).rows;

    beforeAll(async () => {
        admin = new pg.Pool({ connectionString: databaseUrl });
        await admin.query(`CREATE SCHEMA ${schema}`);
        mocks.pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
        await mocks.pool.query("CREATE TABLE companion_instances (id BIGINT PRIMARY KEY)");
        await runMigrations(mocks.pool, migrations);
    });

    beforeEach(async () => {
        mocks.heartbeat = null;
        mocks.cacheUp = true;
        await mocks.pool!.query("TRUNCATE status_daily, status_monitor, ops_events");
    });

    afterAll(async () => {
        await mocks.pool?.end();
        await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await admin.end();
    });

    test("counts minutes, alerts after three minutes down and reports recovery", async () => {
        await tickStatusMonitor(start, probes(true));
        for (let index = 1; index <= 4; index++) await tickStatusMonitor(start + index * minute, probes(false));
        await tickStatusMonitor(start + 5 * minute, probes(true));
        await tickStatusMonitor(start + 6 * minute, probes(null));

        expect(await minutes()).toEqual([
            { component: "bot", day: "2026-12-23", up_minutes: 2, down_minutes: 4 },
            { component: "cache", day: "2026-12-23", up_minutes: 7, down_minutes: 0 },
            { component: "database", day: "2026-12-23", up_minutes: 7, down_minutes: 0 },
            { component: "website", day: "2026-12-23", up_minutes: 7, down_minutes: 0 },
        ]);
        expect(await events()).toEqual([
            { kind: "bot_down", level: "error", title: "Discord bot is down", body: "Down for 3 minutes so far." },
            { kind: "bot_recovered", level: "info", title: "Discord bot recovered", body: "It was down for about 4 minutes." },
        ]);
    });

    test("counts the time the API was not running as website downtime", async () => {
        await tickStatusMonitor(start, probes(true));
        await tickStatusMonitor(start + 90 * 1000, probes(true));
        expect((await minutes()).find(row => row.component === "website")).toMatchObject({ up_minutes: 2, down_minutes: 0 });

        await tickStatusMonitor(start + 90 * 1000 + 10 * minute, probes(true));
        expect((await minutes()).find(row => row.component === "website")).toMatchObject({ up_minutes: 3, down_minutes: 9 });
        expect(await events()).toEqual([expect.objectContaining({ kind: "website_down", title: "Website was down" })]);
    });

    test("builds the 90 day report with live status and backup days", async () => {
        const now = Date.UTC(2026, 11, 23, 12);
        const ago = (hours: number) => new Date(now - hours * 60 * minute);
        mocks.heartbeat = JSON.stringify({ updatedAt: new Date(now).toISOString(), uptimeSeconds: 5, ready: true, guildCount: 1 });
        await mocks.pool!.query(`INSERT INTO status_daily VALUES
            ('bot', '2026-12-23', 1430, 10), ('bot', '2026-12-22', 1440, 0)`);
        await mocks.pool!.query(`INSERT INTO ops_events (source,kind,title,created_at) VALUES
            ('backup','backup_ok','Backup finished', $1), ('backup','backup_failed','Backup failed', $2), ('backup','backup_ok','Backup finished', $3)`,
        [ago(72), ago(24), ago(1)]);

        const report = await statusReport(true, now);
        const bot = report.components.find(component => component.id === "bot")!;
        expect(report.components.map(component => component.id)).toEqual(["website", "bot", "database", "cache", "backups"]);
        expect(bot.status).toBe("operational");
        expect(bot.days).toHaveLength(90);
        expect(bot.days.at(-1)!.state).toBe("minor");
        expect(bot.days.at(-2)!.state).toBe("up");
        expect(bot.days[0].state).toBe("none");
        expect(bot.uptime).toBe(99.65);

        const backups = report.components.find(component => component.id === "backups")!;
        expect(backups.status).toBe("operational");
        expect(backups.days.slice(-4).map(day => day.state)).toEqual(["up", "down", "down", "up"]);
        expect((await statusReport(false, now)).components.map(component => component.id)).not.toContain("backups");

        mocks.cacheUp = false;
        const cacheDown = await statusReport(false, now);
        expect(cacheDown.components.find(component => component.id === "cache")!.status).toBe("down");
        expect(cacheDown.components.find(component => component.id === "bot")!.status).toBe("unknown");
    });

    test("raises one missed backup alert per day", async () => {
        const now = Date.now();
        await mocks.pool!.query("INSERT INTO ops_events (source,kind,title,created_at) VALUES ('backup','backup_ok','Backup finished', now() - interval '27 hours')");
        await checkBackupWatchdog(now);
        await checkBackupWatchdog(now);
        expect((await events()).filter(event => event.kind === "backup_missed")).toHaveLength(1);
    });
});
