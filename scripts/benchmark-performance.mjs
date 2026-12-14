import "dotenv/config";
import express from "express";
import { get } from "node:http";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import process from "node:process";
import console from "node:console";
import { URL } from "node:url";
import { Buffer } from "node:buffer";

if (!process.env.POSTGRES_URL || !process.env.REDIS_URL) {
    throw new Error("POSTGRES_URL and REDIS_URL must be configured");
}
if (process.env.BENCHMARK_POSTGRES_HOST) {
    const url = new URL(process.env.POSTGRES_URL);
    url.hostname = process.env.BENCHMARK_POSTGRES_HOST;
    process.env.POSTGRES_URL = url.toString();
}

const { pool } = await import("../dist/core/database.js");
const { default: playerRouter } = await import("../dist/api/routes/player.js");
const { websiteAssets } = await import("../dist/web/websiteAssets.js");
const website = websiteAssets(process.cwd());
const app = express();
app.use("/api/players", playerRouter);
app.use(website.cacheHeaders, express.static(resolve("public")));
const server = app.listen(0, "127.0.0.1");

function summarize(samples) {
    const sorted = [...samples].sort((a, b) => a - b);
    return {
        samples: sorted.length,
        medianMs: Number(sorted[Math.floor(sorted.length / 2)].toFixed(2)),
        p95Ms: Number(sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(2)),
    };
}

function request(url, headers = {}) {
    return new Promise((resolveRequest, reject) => {
        const start = performance.now();
        get(url, { headers }, response => {
            const chunks = [];
            response.on("data", chunk => { chunks.push(chunk); });
            response.on("end", () => {
                const body = Buffer.concat(chunks);
                resolveRequest({
                    ms: performance.now() - start, status: response.statusCode,
                    headers: response.headers, bytes: body.length, body: body.toString("utf8"),
                });
            });
        }).on("error", reject);
    });
}

try {
    await new Promise(resolveListening => server.once("listening", resolveListening));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Benchmark server did not start");
    const base = `http://127.0.0.1:${address.port}`;
    const players = { before: [], after: [] };
    let beforeBytes = 0, afterBytes = 0;
    let beforePlayers, afterPlayers;
    for (let i = 0; i < 35; i++) {
        for (const [label, path] of [["before", "/api/players"], ["after", "/api/players?view=leaderboard"]]) {
            const result = await request(base + path);
            if (result.status !== 200) throw new Error(`${path} returned ${result.status}`);
            if (i >= 5) players[label].push(result.ms);
            if (label === "before") {
                beforeBytes = result.bytes;
                beforePlayers = JSON.parse(result.body);
            } else {
                afterBytes = result.bytes;
                afterPlayers = JSON.parse(result.body);
            }
        }
    }
    const fields = ["id", "name", "prestige", "level", "experience", "balance"];
    const expected = beforePlayers.map(player => Object.fromEntries(fields.map(field => [field, player[field]])));
    const actual = afterPlayers.map(player => Object.fromEntries(fields.map(field => [field, player[field]])));
    if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error("Leaderboard results do not match");

    const version = await website.version();
    const staticFile = await request(`${base}/styles/main.css?v=${version}`);
    const unversioned = await request(`${base}/styles/main.css`);
    const conditional = await request(`${base}/styles/main.css`, { "If-None-Match": unversioned.headers.etag });
    if (staticFile.status !== 200 || conditional.status !== 304) throw new Error("Static cache validation failed");

    const db = await pool.connect();
    let lobbyResults;
    let playerCount;
    try {
        playerCount = Number((await db.query("SELECT COUNT(*) AS count FROM players")).rows[0].count);
        await db.query("CREATE TEMP TABLE casino_lobbies (id TEXT PRIMARY KEY, data JSONB NOT NULL)");
        const lobbies = Array.from({ length: 200 }, (_, i) => ({
            id: String(i), json: JSON.stringify({ id: String(i), members: [{ id: "p", chips: 1000 }], turn: 0 }),
        }));
        const serial = [], batch = [];
        for (let trial = 0; trial < 12; trial++) {
            let start = performance.now();
            for (const lobby of lobbies) {
                await db.query(`INSERT INTO casino_lobbies (id, data) VALUES ($1, $2::jsonb)
                    ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`, [lobby.id, lobby.json]);
            }
            if (trial >= 2) serial.push(performance.now() - start);
            start = performance.now();
            await db.query(`INSERT INTO casino_lobbies (id, data) SELECT * FROM unnest($1::text[], $2::jsonb[])
                ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`,
            [lobbies.map(lobby => lobby.id), lobbies.map(lobby => lobby.json)]);
            if (trial >= 2) batch.push(performance.now() - start);
        }
        lobbyResults = { before: summarize(serial), after: summarize(batch), changedLobbies: lobbies.length };
    } finally {
        db.release();
    }
    console.log(JSON.stringify({
        measuredAt: new Date().toISOString(), playerCount,
        leaderboard: {
            before: { ...summarize(players.before), bytes: beforeBytes },
            after: { ...summarize(players.after), bytes: afterBytes },
        },
        stylesheet: {
            firstBytes: staticFile.bytes, versionedCacheControl: staticFile.headers["cache-control"],
            conditionalStatus: conditional.status, conditionalBodyBytes: conditional.bytes,
        },
        lobbyUpserts: lobbyResults,
    }, null, 2));
} finally {
    await new Promise((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
    await pool.end();
}
