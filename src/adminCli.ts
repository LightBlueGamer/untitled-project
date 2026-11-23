import { Pool } from "pg";
import { browseTable, listTables, updateRow } from "./adminDatabase.js";
import { readLogs } from "./adminLogs.js";

interface Request {
    action: "tables" | "browse" | "update" | "logs" | "status";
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
