import "dotenv/config";
import express from "express";
import { performance } from "node:perf_hooks";
import process from "node:process";
import console from "node:console";
import { URL } from "node:url";

for (const [name, hostName] of [
    ["POSTGRES_URL", "BENCHMARK_POSTGRES_HOST"],
    ["REDIS_URL", "BENCHMARK_REDIS_HOST"],
]) {
    if (!process.env[name]) throw new Error(`${name} must be configured`);
    if (process.env[hostName]) {
        const url = new URL(process.env[name]);
        url.hostname = process.env[hostName];
        process.env[name] = url.toString();
    }
}

const db = await import("../dist/core/database.js");
let server;
try {
    await db.initRedis();
    const app = express();
    for (let i = 0; i < 25; i++) {
        const { default: router } = await import(`../dist/api/routes/home.js?benchmark=${i}`);
        app.use(`/sample-${i}`, router);
    }
    server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Benchmark server did not start");
    const samples = [];
    for (let i = 0; i < 25; i++) {
        const start = performance.now();
        const response = await globalThis.fetch(`http://127.0.0.1:${address.port}/sample-${i}`);
        const body = await response.json();
        if (!response.ok || typeof body.totalBalance !== "string" || !Array.isArray(body.topPlayers)) {
            throw new Error(`Homepage benchmark request failed (${response.status})`);
        }
        if (i >= 5) samples.push(performance.now() - start);
    }
    const count = await db.pool.query("SELECT COUNT(*) AS count FROM players");
    samples.sort((a, b) => a - b);
    console.log(JSON.stringify({
        players: Number(count.rows[0].count), samples: samples.length,
        medianMs: Number(samples[10].toFixed(2)), p95Ms: Number(samples[18].toFixed(2)),
        timingsMs: samples.map(value => Number(value.toFixed(2))),
    }, null, 2));
} finally {
    if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await db.disconnect();
}
