import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { resolve } from "node:path";

vi.mock("../src/web/auth.js", () => ({ loadSession: vi.fn() }));
vi.mock("../src/classes/Player.js", () => ({ default: { findById: vi.fn() } }));
vi.mock("../src/game/companions/companionStorage.js", () => ({ getCompanionCirculation: vi.fn().mockResolvedValue([]) }));
vi.mock("../src/game/companions/companionInstances.js", () => ({ getProfileCompanionInstances: vi.fn(), renameCompanionInstance: vi.fn() }));
vi.mock("../src/resources/companionImages.js", () => ({
    companionThumbnailSizes: [104, 288, 720],
    companionImageVersion: (key: string, gender?: string, pregnant?: boolean) => key.startsWith("sootsqueak")
        ? `${pregnant ? "pregnant" : gender ?? "default"}-version` : undefined,
    companionThumbnailData: (key: string, _gender?: string, _pregnant?: boolean, size?: number) => key === "sootsqueak"
        ? { data: Buffer.from(size === 104 ? "thumbnail" : `thumbnail ${size}`), extension: "webp" } : undefined,
    companionPortraitUrl: (key: string, gender?: string, pregnant?: boolean) => key.startsWith("sootsqueak")
        ? `/portrait/${key}/${pregnant ? "pregnant" : gender ?? "default"}` : undefined,
    companionAnimationData: (key: string, format: string, gender?: string, pregnant?: boolean) => {
        if (key === "sootsqueak~gold" && format === "avif") throw new Error("encoder unavailable");
        return key === "sootsqueak~silver" || key === "sootsqueak~gold"
            ? { attachment: Buffer.from(pregnant ? "pregnant variant image" : gender === "M" ? "male variant image" : "variant image"), extension: format }
            : key === "sootsqueak" ? pregnant ? { attachment: Buffer.from("pregnant image"), extension: "png" }
                : gender === "M" ? { attachment: Buffer.from("male image"), extension: "png" }
                : { attachment: resolve("public/logo.svg"), extension: "svg" } : undefined;
    },
    companionImageUrl: (key: string, gender?: string, pregnant?: boolean) => key.startsWith("sootsqueak")
        ? `/api/companions/image/${encodeURIComponent(key)}${pregnant ? "?gender=F&appearance=pregnant" : gender === "M" ? "?gender=M" : ""}` : undefined,
    companionThumbnailUrl: (key: string, gender?: string, pregnant?: boolean, size = 104) => key === "sootsqueak"
        ? `/api/companions/thumbnail/${key}${pregnant ? "?gender=F&appearance=pregnant" : gender === "M" ? "?gender=M" : size === 288 ? "?size=288" : ""}${size === 288 && (pregnant || gender === "M") ? "&size=288" : ""}` : undefined,
}));

import router from "../src/api/routes/companions.js";
import Player from "../src/classes/Player.js";
import { getProfileCompanionInstances } from "../src/game/companions/companionInstances.js";

let server: Server;
let url: string;
beforeAll(async () => {
    const app = express();
    app.use("/api/companions", router);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    url = `http://127.0.0.1:${address.port}/api/companions`;
});
afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

describe("companion image API", () => {
    test("serves artwork and advertises it only for pictured companions", async () => {
        expect((await fetch(`${url}/image/sootsqueak`)).status).toBe(200);
        const variantImage = await fetch(`${url}/image/sootsqueak~silver`, { headers: { Accept: "image/avif" } });
        expect(variantImage.headers.get("content-type")).toContain("image/avif");
        expect(variantImage.headers.get("vary")).toContain("Accept");
        expect(await variantImage.text()).toBe("variant image");
        expect((await fetch(`${url}/image/mossprout`)).status).toBe(404);
        const catalog = await (await fetch(`${url}/circulation`)).json();
        expect(catalog.companions.find((entry: { key: string }) => entry.key === "sootsqueak").imageUrl)
            .toBe("/api/companions/image/sootsqueak");
        expect(catalog.companions.find((entry: { key: string }) => entry.key === "sootsqueak").thumbnailUrl)
            .toBe("/api/companions/thumbnail/sootsqueak");
        expect(catalog.companions.find((entry: { key: string }) => entry.key === "mossprout")).not.toHaveProperty("imageUrl");
        const variant = await (await fetch(`${url}/wiki/sootsqueak~silver`)).json();
        expect(variant.imageUrl).toBe("/portrait/sootsqueak~silver/default");
    });

    test("serves thumbnails without changing original image URLs", async () => {
        const thumbnail = await fetch(`${url}/thumbnail/sootsqueak`);
        expect(thumbnail.headers.get("content-type")).toContain("image/webp");
        expect(thumbnail.headers.get("cache-control")).toBe("no-cache");
        expect(await thumbnail.text()).toBe("thumbnail");
        expect((await fetch(`${url}/thumbnail/missing`)).status).toBe(404);
    });

    test.each([
        ["image/avif,image/webp,image/apng,image/gif", "image/avif"],
        ["image/webp,image/apng,image/gif", "image/webp"],
        ["image/apng,image/gif", "image/apng"],
        ["image/gif", "image/gif"],
        ["image/png,image/*;q=0.8,*/*;q=0.5", "image/gif"],
        ["image/avif;q=0,image/webp", "image/webp"],
    ])("negotiates %s", async (accept, expected) => {
        const response = await fetch(`${url}/image/sootsqueak~silver`, { headers: { Accept: accept } });
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain(expected);
    });

    test("falls back when the preferred encoder fails", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            const response = await fetch(`${url}/image/sootsqueak~gold`, {
                headers: { Accept: "image/avif,image/webp,image/gif" },
            });
            expect(response.headers.get("content-type")).toContain("image/webp");
            expect(log).toHaveBeenCalledOnce();
        } finally {
            log.mockRestore();
        }
    });

    test("serves the requested gender for static and variant images", async () => {
        expect(await (await fetch(`${url}/image/sootsqueak?gender=M`)).text()).toBe("male image");
        expect(await (await fetch(`${url}/image/sootsqueak~silver?gender=M`, { headers: { Accept: "image/avif" } })).text())
            .toBe("male variant image");
        expect((await fetch(`${url}/image/sootsqueak?gender=invalid`)).status).toBe(400);
    });

    test("advertises and serves pregnant images, including animated variants", async () => {
        const wiki = await (await fetch(`${url}/wiki/sootsqueak~silver`)).json();
        expect(wiki.imageUrl).toBe("/portrait/sootsqueak~silver/default");
        expect(wiki.maleImageUrl).toBe("/portrait/sootsqueak~silver/M");
        expect(wiki.pregnantImageUrl).toBe("/portrait/sootsqueak~silver/pregnant");
        expect(await (await fetch(`${url}/image/sootsqueak?gender=F&appearance=pregnant`)).text()).toBe("pregnant image");
        expect(await (await fetch(`${url}/image/sootsqueak~silver?gender=F&appearance=pregnant`, { headers: { Accept: "image/avif" } })).text())
            .toBe("pregnant variant image");
        expect((await fetch(`${url}/image/sootsqueak?gender=M&appearance=pregnant`)).status).toBe(400);
        expect((await fetch(`${url}/image/sootsqueak?appearance=pregnant`)).status).toBe(400);
    });

    test("browsers keep a picture only when the address carries its current version", async () => {
        const kept = "private, max-age=2592000, immutable";
        const cacheControl = async (path: string) => (await fetch(`${url}/${path}`)).headers.get("cache-control");
        for (const path of ["thumbnail/sootsqueak", "image/sootsqueak", "image/sootsqueak~silver"]) {
            expect(await cacheControl(`${path}?v=default-version`), path).toBe(kept);
            expect(await cacheControl(`${path}?gender=M&v=M-version`), path).toBe(kept);
            expect(await cacheControl(`${path}?gender=M&v=default-version`), path).toBe("no-cache");
            expect(await cacheControl(`${path}?v=old`), path).toBe("no-cache");
            expect(await cacheControl(path), path).toBe("no-cache");
        }
        expect(await cacheControl("thumbnail/missing?v=default-version")).toBeNull();
    });

    test("serves only the supported thumbnail sizes", async () => {
        for (const [query, text] of [["", "thumbnail"], ["?size=104", "thumbnail"], ["?size=288", "thumbnail 288"], ["?size=720", "thumbnail 720"]]) {
            expect(await (await fetch(`${url}/thumbnail/sootsqueak${query}`)).text()).toBe(text);
        }
        for (const size of ["2048", "0", "", "720px"]) {
            expect((await fetch(`${url}/thumbnail/sootsqueak?size=${size}`)).status, size).toBe(400);
        }
    });

    test("individual profile images use their own gender", async () => {
        vi.mocked(Player.findById).mockResolvedValueOnce({} as Player);
        const potential = { HP: 1, DMG: 1, DEF: 1, SPD: 1, CRIT: 1 };
        vi.mocked(getProfileCompanionInstances).mockResolvedValueOnce([
            { id: "1", key: "sootsqueak", gender: "M", potential, equipped: false, teamSlot: null },
            { id: "2", key: "sootsqueak", gender: "F", potential, equipped: false, teamSlot: null },
        ]);
        const data = await (await fetch(`${url}/player/owner/instances`)).json();
        expect(data.companions.map((copy: { imageUrl: string }) => copy.imageUrl)).toEqual([
            "/api/companions/image/sootsqueak?gender=M", "/api/companions/image/sootsqueak",
        ]);
        expect(data.companions.map((copy: { thumbnailUrl: string }) => copy.thumbnailUrl)).toEqual([
            "/api/companions/thumbnail/sootsqueak?gender=M&size=288", "/api/companions/thumbnail/sootsqueak?size=288",
        ]);
    });
});
