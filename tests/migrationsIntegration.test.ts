import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import pg from "pg";
import { runMigrations, type Migration } from "../src/core/migrations.js";
import { migrations as registered } from "../src/migrations/index.js";

const databaseUrl = process.env.TEST_POSTGRES_URL;
const integration = databaseUrl ? describe : describe.skip;

integration("database migrations on PostgreSQL", () => {
    const prefix = `test_migrations_${process.pid}_${Date.now()}`;
    let admin: pg.Pool;
    const pools: pg.Pool[] = [];
    let counter = 0;

    async function freshSchema(): Promise<string> {
        const schema = `${prefix}_${counter++}`;
        await admin.query(`CREATE SCHEMA ${schema}`);
        return schema;
    }

    function poolFor(schema: string): pg.Pool {
        const pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
        pools.push(pool);
        return pool;
    }

    const tables = async (pool: pg.Pool) =>
        (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() ORDER BY 1"))
            .rows.map(row => row.table_name);
    const recorded = async (pool: pg.Pool) =>
        (await pool.query("SELECT version, name FROM schema_migrations ORDER BY version")).rows;

    const first: Migration = { version: 1, name: "create_widgets", sql: "CREATE TABLE widgets (id INTEGER PRIMARY KEY)" };
    const second: Migration = { version: 2, name: "add_widget_name", sql: "ALTER TABLE widgets ADD COLUMN name TEXT" };

    beforeAll(() => {
        admin = new pg.Pool({ connectionString: databaseUrl });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    afterAll(async () => {
        await Promise.all(pools.map(pool => pool.end()));
        const { rows } = await admin.query("SELECT nspname FROM pg_namespace WHERE nspname LIKE $1", [`${prefix}%`]);
        for (const { nspname } of rows) await admin.query(`DROP SCHEMA ${nspname} CASCADE`);
        await admin.end();
    });

    test("applies pending migrations in order and only once", async () => {
        const pool = poolFor(await freshSchema());
        vi.spyOn(console, "log").mockImplementation(() => {});

        expect(await runMigrations(pool, [first])).toEqual([1]);
        expect(await runMigrations(pool, [first, second])).toEqual([2]);
        expect(await runMigrations(pool, [first, second])).toEqual([]);

        expect(await recorded(pool)).toEqual([
            { version: 1, name: "create_widgets" },
            { version: 2, name: "add_widget_name" },
        ]);
        const columns = await pool.query("SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'widgets' ORDER BY 1");
        expect(columns.rows.map(row => row.column_name)).toEqual(["id", "name"]);
    });

    test("rolls back a failing migration and keeps the ones before it", async () => {
        const pool = poolFor(await freshSchema());
        vi.spyOn(console, "log").mockImplementation(() => {});
        const broken: Migration = {
            version: 2,
            name: "broken_change",
            sql: "CREATE TABLE half_done (id INTEGER); SELECT * FROM missing_table",
        };

        await expect(runMigrations(pool, [first, broken])).rejects.toThrow("Migration 2_broken_change failed");

        expect(await recorded(pool)).toEqual([{ version: 1, name: "create_widgets" }]);
        expect(await tables(pool)).toEqual(["schema_migrations", "widgets"]);
    });

    test("concurrent startups apply each migration exactly once", async () => {
        const schema = await freshSchema();
        vi.spyOn(console, "log").mockImplementation(() => {});
        const counted: Migration = {
            version: 1,
            name: "count_runs",
            sql: "CREATE TABLE IF NOT EXISTS runs (n INTEGER); INSERT INTO runs VALUES (1)",
        };

        const results = await Promise.all([poolFor(schema), poolFor(schema), poolFor(schema)]
            .map(pool => runMigrations(pool, [counted])));

        expect(results.flat()).toEqual([1]);
        const pool = poolFor(schema);
        expect((await pool.query("SELECT count(*)::int AS runs FROM runs")).rows[0].runs).toBe(1);
    });

    test("warns instead of re-running a migration that was edited after it was applied", async () => {
        const pool = poolFor(await freshSchema());
        vi.spyOn(console, "log").mockImplementation(() => {});
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        await runMigrations(pool, [first]);

        expect(await runMigrations(pool, [{ ...first, sql: "CREATE TABLE widgets (id BIGINT PRIMARY KEY)" }])).toEqual([]);

        expect(error).toHaveBeenCalledWith(expect.stringContaining("1_create_widgets changed after it was applied"));
    });

    test("registered migrations apply to a fresh database and to one that already has their tables", async () => {
        vi.spyOn(console, "log").mockImplementation(() => {});
        const fresh = poolFor(await freshSchema());
        await fresh.query("CREATE TABLE companion_instances (id BIGINT PRIMARY KEY)");
        expect(await runMigrations(fresh)).toEqual(registered.map(migration => migration.version));
        expect(await tables(fresh)).toContain("casino_lobby_escrow");

        const existing = poolFor(await freshSchema());
        await existing.query("CREATE TABLE companion_instances (id BIGINT PRIMARY KEY)");
        await existing.query("CREATE TABLE casino_lobby_escrow (lobby_id TEXT NOT NULL, user_id TEXT NOT NULL, amount NUMERIC NOT NULL CHECK (amount > 0), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (lobby_id, user_id))");
        expect(await runMigrations(existing)).toEqual(registered.map(migration => migration.version));
        expect(await runMigrations(existing)).toEqual([]);
    });
});
