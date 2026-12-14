import { mkdtemp, readFile, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setImmediate } from "node:timers";
import { Buffer } from "node:buffer";
import console from "node:console";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { companionAnimationData, setStoredCompanionImage } from "../dist/resources/companionImages.js";

const source = await readFile("src/resources/companion-images/Mossprout.png");
const cacheHitProcess = process.argv[2] === "--cache-hit-after-restart";
const cacheDirectory = cacheHitProcess
    ? process.env.COMPANION_ANIMATION_CACHE_DIR
    : await mkdtemp(join(tmpdir(), "companion-animation-benchmark-"));
if (!cacheDirectory) throw new Error("Missing companion animation cache directory");
if (!cacheHitProcess) process.env.COMPANION_ANIMATION_CACHE_DIR = cacheDirectory;
const refresh = () => {
    setStoredCompanionImage("mossprout", "default", { data: Buffer.from(source), extension: "png" });
    setStoredCompanionImage("mossprout", "male", null);
    setStoredCompanionImage("mossprout", "pregnant", null);
};
async function measure() {
    const start = performance.now();
    let eventLoopSetupMs = 0;
    const eventLoopTick = new Promise(resolve => setImmediate(() => {
        eventLoopSetupMs = Number((performance.now() - start).toFixed(2));
        resolve();
    }));
    const pending = companionAnimationData("mossprout~gold", "avif");
    await eventLoopTick;
    const result = await pending;
    const ms = performance.now() - start;
    if (!result || !Buffer.isBuffer(result.attachment)) throw new Error("Missing animated image");
    return { data: result.attachment, ms: Number(ms.toFixed(2)), eventLoopSetupMs };
}

try {
    refresh();
    const first = await measure();
    if (cacheHitProcess) {
        console.log(JSON.stringify({ diskCacheHitMs: first.ms }, null, 2));
    } else {
        const warm = await measure();
        const samples = [];
        for (let i = 0; i < 5; i++) {
            refresh();
            const result = await measure();
            if (!result.data.equals(first.data)) throw new Error("Animation changed after an unchanged refresh");
            samples.push(result.ms);
        }
        const restarted = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--cache-hit-after-restart"], {
            encoding: "utf8",
            env: { ...process.env },
        });
        if (restarted.error) throw restarted.error;
        if (restarted.status !== 0) throw new Error(`Restarted cache benchmark failed: ${restarted.stderr}`);
        const diskCacheHitMs = JSON.parse(restarted.stdout).diskCacheHitMs;
        if (typeof diskCacheHitMs !== "number") throw new Error("Restarted cache benchmark returned no timing");
        samples.sort((a, b) => a - b);
        console.log(JSON.stringify({
            format: "avif", bytes: first.data.length, initialMs: first.ms, warmMs: warm.ms,
            initialEventLoopSetupMs: first.eventLoopSetupMs,
            diskCacheHitAfterRestartMs: diskCacheHitMs,
            postRefreshMedianMs: samples[2], postRefreshSamplesMs: samples,
        }, null, 2));
    }
} finally {
    if (!cacheHitProcess) await rm(cacheDirectory, { recursive: true, force: true });
}
