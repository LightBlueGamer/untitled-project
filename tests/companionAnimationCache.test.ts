import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { readOrCreateCompanionAnimation } from "../src/resources/companionAnimationCache.js";

test("reuses content-addressed animations and separates source variants", async () => {
    const directory = await mkdtemp(join(tmpdir(), "companion-animation-cache-test-"));
    const fallbackDirectory = await mkdtemp(join(tmpdir(), "companion-animation-prebuilt-test-"));
    const render = vi.fn(async () => Buffer.from("encoded animation"));
    try {
        const source = Buffer.from("custom companion artwork");
        const first = await readOrCreateCompanionAnimation(directory, source, "gold", "avif", render);
        const cached = await readOrCreateCompanionAnimation(directory, source, "gold", "avif", render);
        const otherVariant = await readOrCreateCompanionAnimation(directory, source, "silver", "avif", render);
        const changedSource = await readOrCreateCompanionAnimation(directory, Buffer.from("updated artwork"), "gold", "avif", render);

        expect(cached).toEqual(first);
        expect(otherVariant).toEqual(first);
        expect(changedSource).toEqual(first);
        expect(render).toHaveBeenCalledTimes(3);
        expect((await readdir(directory)).filter(name => name.endsWith(".avif"))).toHaveLength(3);
        expect((await readdir(directory)).some(name => name.endsWith(".tmp"))).toBe(false);
    } finally {
        await rm(directory, { recursive: true, force: true });
        await rm(fallbackDirectory, { recursive: true, force: true });
    }
});

test("reads bundled precomputed animations before generating a cache miss", async () => {
    const directory = await mkdtemp(join(tmpdir(), "companion-animation-cache-test-"));
    const fallbackDirectory = await mkdtemp(join(tmpdir(), "companion-animation-prebuilt-test-"));
    try {
        const source = Buffer.from("bundled companion artwork");
        const prebuilt = Buffer.from("precomputed animation");
        await readOrCreateCompanionAnimation(fallbackDirectory, source, "gold", "avif", async () => prebuilt);
        const render = vi.fn(async () => Buffer.from("unexpected render"));
        const cached = await readOrCreateCompanionAnimation(
            directory, source, "gold", "avif", render, fallbackDirectory,
        );

        expect(cached).toEqual(prebuilt);
        expect(render).not.toHaveBeenCalled();
        expect(await readdir(directory)).toHaveLength(0);
    } finally {
        await rm(directory, { recursive: true, force: true });
        await rm(fallbackDirectory, { recursive: true, force: true });
    }
});
