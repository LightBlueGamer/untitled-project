import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { ADVISORY_LOCKS } from "./advisoryLocks.js";
import { migrations as registeredMigrations } from "../migrations/index.js";

export interface Migration {
    version: number;
    name: string;
    sql: string;
}

export function migrationChecksum(migration: Migration): string {
    return createHash("sha256").update(migration.sql).digest("hex");
}

export function validateMigrations(migrations: readonly Migration[]): void {
    migrations.forEach((migration, index) => {
        if (migration.version !== index + 1) {
            throw new Error(`Migration ${migration.name} has version ${migration.version}, expected ${index + 1}`);
        }
        if (!/^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(migration.name)) {
            throw new Error(`Migration ${migration.version} has an invalid name: ${migration.name}`);
        }
        if (!migration.sql.trim()) {
            throw new Error(`Migration ${migration.version} has no SQL`);
        }
    });
}

async function appliedMigrations(client: PoolClient): Promise<Map<number, { name: string; checksum: string }>> {
    await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            checksum TEXT NOT NULL,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
    `);
    const { rows } = await client.query<{ version: number; name: string; checksum: string }>(
        "SELECT version, name, checksum FROM schema_migrations",
    );
    return new Map(rows.map(row => [row.version, { name: row.name, checksum: row.checksum }]));
}

export async function runMigrations(pool: Pool, migrations: readonly Migration[] = registeredMigrations): Promise<number[]> {
    validateMigrations(migrations);
    const client = await pool.connect();
    const applied: number[] = [];
    try {
        await client.query("SELECT pg_advisory_lock($1)", [ADVISORY_LOCKS.migrations]);
        try {
            const done = await appliedMigrations(client);
            for (const version of done.keys()) {
                if (version > migrations.length) {
                    console.warn(`Database has migration ${version}, which this version of the code does not know about`);
                }
            }
            for (const migration of migrations) {
                const checksum = migrationChecksum(migration);
                const existing = done.get(migration.version);
                if (existing) {
                    if (existing.checksum !== checksum) {
                        console.error(`Migration ${migration.version}_${migration.name} changed after it was applied; add a new migration instead`);
                    }
                    continue;
                }
                await client.query("BEGIN");
                try {
                    await client.query(migration.sql);
                    await client.query(
                        "INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)",
                        [migration.version, migration.name, checksum],
                    );
                    await client.query("COMMIT");
                } catch (error) {
                    await client.query("ROLLBACK").catch(() => undefined);
                    throw new Error(`Migration ${migration.version}_${migration.name} failed`, { cause: error });
                }
                applied.push(migration.version);
                console.log(`Applied migration ${migration.version}_${migration.name}`);
            }
        } finally {
            await client.query("SELECT pg_advisory_unlock($1)", [ADVISORY_LOCKS.migrations]).catch(() => undefined);
        }
    } finally {
        client.release();
    }
    return applied;
}
