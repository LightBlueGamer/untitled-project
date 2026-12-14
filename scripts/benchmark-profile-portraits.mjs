import "dotenv/config";
import express from "express";
import { performance } from "node:perf_hooks";
import process from "node:process";
import console from "node:console";
import { URL, URLSearchParams } from "node:url";

const mode = process.argv[2] ?? "original";
if (mode !== "original" && mode !== "thumbnail") throw new Error("Choose original or thumbnail");
if (!process.env.POSTGRES_URL || !process.env.REDIS_URL) throw new Error("Database URLs must be configured");
if (process.env.BENCHMARK_POSTGRES_HOST) {
    const url = new URL(process.env.POSTGRES_URL);
    url.hostname = process.env.BENCHMARK_POSTGRES_HOST;
    process.env.POSTGRES_URL = url.toString();
}

const cases = {
    groups: [{ key: "mossprout" }, { key: "coinling" }, { key: "sootsqueak" }],
    copies: [
        { key: "mossprout" },
        { key: "mossprout", gender: "M" },
        { key: "mossprout", gender: "F", pregnant: true },
    ],
    team: [{ key: "mossprout", gender: "M" }, { key: "coinling" }, { key: "sootsqueak", gender: "M" }],
};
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
    const results = {};
    for (const [name, portraits] of Object.entries(cases)) {
        const samples = [];
        for (let round = 0; round < 4; round++) {
            let bytes = 0;
            const start = performance.now();
            for (const portrait of portraits) {
                const query = new URLSearchParams();
                if (portrait.gender) query.set("gender", portrait.gender);
                if (portrait.pregnant) query.set("appearance", "pregnant");
                if (mode === "thumbnail" && name !== "groups") query.set("size", "288");
                const path = `/api/companions/${mode === "thumbnail" ? "thumbnail" : "image"}/${portrait.key}?${query}`;
                const response = await globalThis.fetch(new URL(path, base));
                if (!response.ok) throw new Error(`Image request failed (${response.status})`);
                bytes += (await response.arrayBuffer()).byteLength;
            }
            samples.push({ bytes, ms: Number((performance.now() - start).toFixed(2)) });
        }
        const warm = samples.slice(1).map(sample => sample.ms).sort((a, b) => a - b);
        results[name] = { images: portraits.length, bytes: samples[0].bytes, firstMs: samples[0].ms, warmMedianMs: warm[1] };
    }
    console.log(JSON.stringify({ mode, results }, null, 2));
} finally {
    if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await db.disconnect();
}
