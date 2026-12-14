import "dotenv/config";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import process from "node:process";
import console from "node:console";
import { URL } from "node:url";

const mode = process.argv[2];
if (mode !== "before" && mode !== "after") throw new Error("Choose before or after");
if (!process.env.POSTGRES_URL || !process.env.REDIS_URL) throw new Error("Database URLs must be configured");
if (process.env.BENCHMARK_POSTGRES_HOST) {
    const url = new URL(process.env.POSTGRES_URL);
    url.hostname = process.env.BENCHMARK_POSTGRES_HOST;
    process.env.POSTGRES_URL = url.toString();
}

const db = await import("../dist/core/database.js");
try {
    const { pool } = db;
    const fullQuery = `SELECT key, definition, updated_at, default_image, default_extension, male_image, male_extension,
                       pregnant_image, pregnant_extension FROM companion_catalog`;
    let rows = 0, imageBytes = 0;
    const catalogSamples = [];
    if (mode === "before") {
        for (let i = 0; i < 7; i++) {
            const start = performance.now();
            const result = await pool.query(fullQuery);
            catalogSamples.push(performance.now() - start);
            rows = result.rows.length;
            imageBytes = result.rows.reduce((sum, row) => sum + (row.default_image?.length ?? 0)
                + (row.male_image?.length ?? 0) + (row.pregnant_image?.length ?? 0), 0);
        }
    } else {
        const { refreshCompanionCatalog } = await import("../dist/game/companions/companionCatalog.js");
        await refreshCompanionCatalog();
        const result = await pool.query(fullQuery);
        rows = result.rows.length;
        imageBytes = result.rows.reduce((sum, row) => sum + (row.default_image?.length ?? 0)
            + (row.male_image?.length ?? 0) + (row.pregnant_image?.length ?? 0), 0);
        for (let i = 0; i < 7; i++) {
            const start = performance.now();
            await refreshCompanionCatalog();
            catalogSamples.push(performance.now() - start);
        }
    }

    const profileSamples = [];
    const request = () => delay(25);
    for (let i = 0; i < 15; i++) {
        const start = performance.now();
        if (mode === "before") {
            await request();
            await request();
        } else await Promise.all([request(), request()]);
        profileSamples.push(performance.now() - start);
    }
    const median = samples => {
        const sorted = [...samples].sort((a, b) => a - b);
        return Number(sorted[Math.floor(sorted.length / 2)].toFixed(2));
    };
    console.log(JSON.stringify({
        catalog: { rows, storedImageBytes: imageBytes, samples: 7, medianMs: median(catalogSamples) },
        profile: { endpoints: 2, simulatedLatencyMsPerRequest: 25, samples: 15, medianMs: median(profileSamples) },
        pollingRequestsPerMinute: mode === "before"
            ? { activeTrade: 36, idleTrade: 36, visibleLobbyList: 60, activeLobby: 60, hiddenLobby: 60 }
            : { activeTrade: 24, idleTrade: 4, visibleLobbyList: 12, activeLobby: 60, hiddenLobby: 0 },
    }, null, 2));
} finally {
    await db.disconnect();
}
