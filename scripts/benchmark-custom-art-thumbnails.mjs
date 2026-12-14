import { createCanvas } from "@napi-rs/canvas";
import { performance } from "node:perf_hooks";
import console from "node:console";
import { companionThumbnailData, setStoredCompanionImage } from "../dist/resources/companionImages.js";

const canvas = createCanvas(1024, 512);
const context = canvas.getContext("2d");
for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 32; x++) {
        context.fillStyle = `hsl(${(x * 19 + y * 31) % 360}, 70%, ${(x + y) % 2 ? 35 : 65}%)`;
        context.fillRect(x * 32, y * 32, 32, 32);
    }
}
const artwork = canvas.toBuffer("image/png");

try {
    setStoredCompanionImage("mossprout", "default", { data: artwork, extension: "png" });
    const measurements = [];
    for (const size of [104, 288]) {
        const start = performance.now();
        const cold = await companionThumbnailData("mossprout", undefined, false, size);
        const coldMs = performance.now() - start;
        if (!cold || cold.extension !== "webp") throw new Error(`Missing ${size}px custom-art thumbnail`);

        const warmStart = performance.now();
        const warm = await companionThumbnailData("mossprout", undefined, false, size);
        const warmMs = performance.now() - warmStart;
        if (warm !== cold) throw new Error(`Warm ${size}px thumbnail did not use the cache`);
        measurements.push({
            size,
            bytes: cold.data.length,
            coldMs: Number(coldMs.toFixed(2)),
            warmMs: Number(warmMs.toFixed(2)),
        });
    }
    console.log(JSON.stringify({ artworkBytes: artwork.length, measurements }, null, 2));
} finally {
    setStoredCompanionImage("mossprout", "default", null);
}
