import { performance } from "node:perf_hooks";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import console from "node:console";
import { websiteAssets } from "../dist/web/websiteAssets.js";

const root = process.cwd();
let files = 0;
let bytes = 0;
async function countFiles(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) await countFiles(path);
        else if (entry.isFile()) {
            files++;
            bytes += (await stat(path)).size;
        }
    }
}
await countFiles(join(root, "public"));
await countFiles(join(root, "private"));

const realNow = Date.now;
let clock = realNow();
Date.now = () => clock;
try {
    const site = websiteAssets(root);
    const initial = await site.version();
    const samples = [];
    for (let i = 0; i < 22; i++) {
        clock += 5_001;
        const start = performance.now();
        const current = await site.version();
        const elapsed = performance.now() - start;
        if (current !== initial) throw new Error("Website files changed during the benchmark");
        if (i >= 2) samples.push(elapsed);
    }
    samples.sort((a, b) => a - b);
    console.log(JSON.stringify({
        files, bytes, samples: samples.length,
        medianMs: Number(samples[10].toFixed(2)),
        p95Ms: Number(samples[18].toFixed(2)),
    }, null, 2));
} finally {
    Date.now = realNow;
}
