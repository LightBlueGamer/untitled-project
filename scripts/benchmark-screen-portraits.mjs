import { performance } from "node:perf_hooks";
import process from "node:process";
import console from "node:console";
import { URL, URLSearchParams } from "node:url";

const mode = process.argv[2];
if (mode !== "original" && mode !== "thumbnail") throw new Error("Choose original or thumbnail");
const base = process.argv[3] ?? "http://127.0.0.1:3001";
const cases = {
    marketplace: { size: 288, portraits: [{ key: "mossprout" }, { key: "dewkip", gender: "M" }, { key: "sootsqueak" }] },
    trades: { size: 104, portraits: [{ key: "mossprout", gender: "M" }, { key: "sootsqueak" }] },
    family: { size: 288, portraits: [{ key: "mossprout", gender: "F", pregnant: true }, { key: "mossprout", gender: "M" }, { key: "sootsqueak" }] },
    painiataro: { size: 104, portraits: [{ key: "sootsqueak" }, { key: "coinling" }, { key: "cloverhop" }] },
};

const results = {};
for (const [name, { size, portraits }] of Object.entries(cases)) {
    const urls = portraits.map(portrait => {
        const query = new URLSearchParams();
        if (portrait.gender) query.set("gender", portrait.gender);
        if (portrait.pregnant) query.set("appearance", "pregnant");
        if (mode === "thumbnail" && size === 288) query.set("size", "288");
        return `/api/companions/${mode === "thumbnail" ? "thumbnail" : "image"}/${portrait.key}${query.size ? `?${query}` : ""}`;
    });
    const samples = [];
    for (let round = 0; round < 8; round++) {
        let bytes = 0;
        const start = performance.now();
        for (const path of urls) {
            const response = await globalThis.fetch(new URL(path, base), { headers: { Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8" } });
            if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) {
                throw new Error(`Image request failed (${response.status}): ${path}`);
            }
            bytes += (await response.arrayBuffer()).byteLength;
        }
        samples.push({ bytes, ms: Number((performance.now() - start).toFixed(2)) });
    }
    if (samples.some(sample => sample.bytes !== samples[0].bytes)) throw new Error("Image payload changed during measurement");
    const warm = samples.slice(1).map(sample => sample.ms).sort((a, b) => a - b);
    results[name] = { urls, bytes: samples[0].bytes, firstMs: samples[0].ms, warmMedianMs: warm[3], warmSamplesMs: warm };
}
console.log(JSON.stringify({ mode, results }, null, 2));
