import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { Buffer } from "node:buffer";
import console from "node:console";
import { companionAnimationData, setStoredCompanionImage } from "../dist/resources/companionImages.js";

const source = await readFile("src/resources/companion-images/Mossprout.png");
const refresh = () => {
    setStoredCompanionImage("mossprout", "default", { data: Buffer.from(source), extension: "png" });
    setStoredCompanionImage("mossprout", "male", null);
    setStoredCompanionImage("mossprout", "pregnant", null);
};
async function measure() {
    const start = performance.now();
    const result = await companionAnimationData("mossprout~gold", "avif");
    const ms = performance.now() - start;
    if (!result || !Buffer.isBuffer(result.attachment)) throw new Error("Missing animated image");
    return { data: result.attachment, ms: Number(ms.toFixed(2)) };
}

refresh();
const first = await measure();
const warm = await measure();
const samples = [];
for (let i = 0; i < 5; i++) {
    refresh();
    const result = await measure();
    if (!result.data.equals(first.data)) throw new Error("Animation changed after an unchanged refresh");
    samples.push(result.ms);
}
samples.sort((a, b) => a - b);
console.log(JSON.stringify({
    format: "avif", bytes: first.data.length, initialMs: first.ms, warmMs: warm.ms,
    postRefreshMedianMs: samples[2], postRefreshSamplesMs: samples,
}, null, 2));
