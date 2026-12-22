// Admin helper for scripts/test-integration.sh: creates, drops and flushes the disposable
// integration-test databases through the project's own pg/redis clients, so the runner works
// against any test PostgreSQL/Redis (local Compose containers or CI service containers).
// Usage: node scripts/test-db-admin.mjs reset-db <name> | drop-db <name> | flush-redis
import process from "node:process";
import pg from "pg";
import { createClient } from "redis";

const [command, name] = process.argv.slice(2);
const adminUrl = process.env.TEST_DB_ADMIN_URL;
const redisUrl = process.env.TEST_DB_REDIS_URL;

function quoteIdentifier(value) {
    if (!value || !/^[a-z0-9_]+$/.test(value)) throw new Error(`Invalid database name: ${value}`);
    return `"${value}"`;
}

async function withPostgres(task) {
    if (!adminUrl) throw new Error("TEST_DB_ADMIN_URL is not set");
    const client = new pg.Client({ connectionString: adminUrl });
    await client.connect();
    try {
        await task(client);
    } finally {
        await client.end();
    }
}

switch (command) {
    case "reset-db":
        await withPostgres(async (client) => {
            await client.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(name)} WITH (FORCE)`);
            await client.query(`CREATE DATABASE ${quoteIdentifier(name)}`);
        });
        break;
    case "drop-db":
        await withPostgres((client) =>
            client.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(name)} WITH (FORCE)`));
        break;
    case "flush-redis": {
        if (!redisUrl) throw new Error("TEST_DB_REDIS_URL is not set");
        const client = createClient({ url: redisUrl });
        await client.connect();
        try {
            await client.flushAll();
        } finally {
            await client.close();
        }
        break;
    }
    default:
        throw new Error(`Unknown command: ${command}`);
}
