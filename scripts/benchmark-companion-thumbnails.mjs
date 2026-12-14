import "dotenv/config";
import express from "express";
import { performance } from "node:perf_hooks";
import process from "node:process";
import console from "node:console";
import { URL } from "node:url";

if (!process.env.POSTGRES_URL || !process.env.REDIS_URL) {
    throw new Error("POSTGRES_URL and REDIS_URL must be configured");
}
if (process.env.BENCHMARK_POSTGRES_HOST) {
    const url = new URL(process.env.POSTGRES_URL);
    url.hostname = process.env.BENCHMARK_POSTGRES_HOST;
    process.env.POSTGRES_URL = url.toString();
}

const db = await import("../dist/core/database.js");
let server;
try {
    const { refreshCompanionCatalog } = await import("../dist/game/companions/companionCatalog.js");
    const { default: router } = await import("../dist/api/routes/companions.js");
    await refreshCompanionCatalog();
    const app = express();
    app.use("/api/companions", router);
    server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Benchmark server did not start");
    const base = `http://127.0.0.1:${address.port}`;
    const catalogResponse = await globalThis.fetch(`${base}/api/companions/circulation`);
    if (!catalogResponse.ok) throw new Error(`Catalog returned ${catalogResponse.status}`);
    const catalog = await catalogResponse.json();
    const images = catalog.companions.filter(entry => entry.imageUrl).map(entry => entry.thumbnailUrl ?? entry.imageUrl);
    if (!images.length) throw new Error("No companion images found");
    const rounds = [];
    for (let round = 0; round < 6; round++) {
        let bytes = 0;
        const start = performance.now();
        for (const image of images) {
            const response = await globalThis.fetch(new URL(image, base));
            if (!response.ok) throw new Error(`Image returned ${response.status}`);
            bytes += (await response.arrayBuffer()).byteLength;
        }
        rounds.push({ bytes, ms: Number((performance.now() - start).toFixed(2)) });
    }
    const warmTimes = rounds.slice(1).map(round => round.ms).sort((a, b) => a - b);
    console.log(JSON.stringify({ images: images.length, cold: rounds[0], warmMedianMs: warmTimes[2], rounds }, null, 2));
} finally {
    if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await db.disconnect();
}
