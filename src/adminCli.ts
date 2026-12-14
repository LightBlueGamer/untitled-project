import { Pool } from "pg";
import { browseTable, listTables, updateRow } from "./admin/adminDatabase.js";
import { readLogs } from "./admin/adminLogs.js";
import { createClient } from "redis";
import { botHeartbeatKey, statusSnapshot } from "./admin/adminStatus.js";
import { websiteDiscordStatsKey } from "./web/websiteStats.js";

interface Request {
    action: "tables" | "browse" | "update" | "logs" | "status" | "bot-status";
    schema?: string;
    table?: string;
    original?: unknown;
    values?: unknown;
    columns?: unknown;
    offset?: number;
    filter?: string;
    tail?: boolean;
}

async function readRequest(): Promise<Request> {
    let input = "";
    for await (const chunk of process.stdin) {
        input += String(chunk);
        if (input.length > 1024 * 1024) throw new Error("Request too large");
    }
    return JSON.parse(input) as Request;
}

async function main() {
    const request = await readRequest();
    if (request.action === "status") return { ready: true };
    if (request.action === "bot-status") {
        if (!process.env.REDIS_URL) throw new Error("REDIS_URL is not configured");
        const cache = createClient({ url: process.env.REDIS_URL, socket: { connectTimeout: 5000, reconnectStrategy: false } });
        cache.on("error", error => process.stderr.write(`Status cache error: ${error.message}\n`));
        try {
            await cache.connect();
            const [heartbeat, source] = await Promise.all([
                cache.get(botHeartbeatKey),
                cache.get(websiteDiscordStatsKey),
            ]);
            return statusSnapshot(heartbeat, source);
        } finally {
            if (cache.isOpen) await cache.quit();
        }
    }
    if (request.action === "logs") return readLogs("/var/log/prestigious", request);
    if (!["tables", "browse", "update"].includes(request.action)) throw new Error("Invalid request");
    if (!process.env.POSTGRES_URL) throw new Error("POSTGRES_URL is not configured");
    const pool = new Pool({ connectionString: process.env.POSTGRES_URL, max: 1 });
    try {
        if (request.action === "tables") return await listTables(pool);
        if (request.action === "browse") return await browseTable(pool, request);
        return await updateRow(pool, request);
    } finally {
        await pool.end();
    }
}

main().then(result => process.stdout.write(JSON.stringify({ ok: true, result }) + "\n")).catch(error => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
});
