import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { CompanionVariant } from "./companions.js";
import type { CompanionAnimationFormat } from "./companionAnimationPool.js";

const maxCacheFiles = 512;
const bundledCacheDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "../companion-animations");

export function companionAnimationCacheDirectory(): string {
    return resolve(process.env.COMPANION_ANIMATION_CACHE_DIR ?? join(tmpdir(), "prestigious-companion-animations"));
}

export async function readOrCreateCompanionAnimation(
    directory: string,
    source: Buffer,
    variant: CompanionVariant,
    format: CompanionAnimationFormat,
    create: () => Promise<Buffer>,
    fallbackDirectory = bundledCacheDirectory,
): Promise<Buffer> {
    const sourceHash = createHash("sha256").update(source).digest("hex");
    const fileName = `${sourceHash}-${variant}.${format}`;
    const cachePath = join(directory, fileName);
    for (const candidate of new Set([cachePath, join(fallbackDirectory, fileName)])) {
        try {
            return await readFile(candidate);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
    }

    const data = await create();
    await mkdir(directory, { recursive: true });
    const temporaryPath = `${cachePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
        await writeFile(temporaryPath, data, { flag: "wx" });
        await rename(temporaryPath, cachePath);
    } finally {
        await rm(temporaryPath, { force: true });
    }
    await trimCache(directory);
    return data;
}

async function trimCache(directory: string): Promise<void> {
    const entries = (await readdir(directory)).filter(name => /\.(?:avif|webp|apng|gif)$/.test(name));
    if (entries.length <= maxCacheFiles) return;
    const files: { path: string; mtimeMs: number }[] = [];
    for (const name of entries) {
        const path = join(directory, name);
        try {
            files.push({ path, mtimeMs: (await stat(path)).mtimeMs });
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
    }
    files.sort((first, second) => first.mtimeMs - second.mtimeMs);
    await Promise.all(files.slice(0, Math.max(0, files.length - maxCacheFiles)).map(file => rm(file.path, { force: true })));
}
