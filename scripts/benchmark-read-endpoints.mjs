import { performance } from "node:perf_hooks";
import process from "node:process";
import console from "node:console";
import { URL } from "node:url";

const base = process.argv[2] ?? "http://127.0.0.1:3001";
const paths = [
    "/api/home",
    "/api/items/wild_berries/highlights",
    "/api/companions/wiki/mossprout/highlights",
];

for (const path of paths) {
    const times = [];
    let bytes = 0;
    for (let i = 0; i < 35; i++) {
        const start = performance.now();
        const response = await globalThis.fetch(new URL(path, base));
        bytes = (await response.arrayBuffer()).byteLength;
        if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
        if (i >= 5) times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    console.log(JSON.stringify({
        path, bytes, samples: times.length,
        medianMs: Number(times[15].toFixed(2)), p95Ms: Number(times[28].toFixed(2)),
    }));
}
