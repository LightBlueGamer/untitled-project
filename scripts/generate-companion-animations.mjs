import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { Buffer } from "node:buffer";
import console from "node:console";
import process from "node:process";
import { companionAnimationData, companionImage } from "../dist/resources/companionImages.js";
import { companions } from "../dist/resources/companions.js";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const outputDirectory = resolve(root, "dist/companion-animations");
process.env.COMPANION_ANIMATION_CACHE_DIR = outputDirectory;
await mkdir(outputDirectory, { recursive: true });

const appearances = [
    { gender: undefined, pregnant: false },
    { gender: "M", pregnant: false },
    { gender: "F", pregnant: true },
];
const tasks = [];
for (const key of Object.keys(companions)) {
    for (const { gender, pregnant } of appearances) {
        if (!companionImage(key, gender, pregnant)) continue;
        for (const variant of ["silver", "gold", "shimmering", "rainbow"]) {
            tasks.push({ key: `${key}~${variant}`, gender, pregnant, format: "avif" });
        }
    }
}

let encodedBytes = 0;
for (let offset = 0; offset < tasks.length; offset += 4) {
    const batch = tasks.slice(offset, offset + 4);
    const results = await Promise.all(batch.map(async ({ key, gender, pregnant, format }) => {
        const image = await companionAnimationData(key, format, gender, pregnant);
        if (!image || !Buffer.isBuffer(image.attachment)) throw new Error(`Failed to precompute ${key} (${format})`);
        return image.attachment.length;
    }));
    encodedBytes += results.reduce((total, size) => total + size, 0);
}

console.log(`Precomputed ${tasks.length} companion animations (${(encodedBytes / 1024 / 1024).toFixed(1)} MiB).`);
