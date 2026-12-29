import { describe, expect, test, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { EmbedBuilder } from "discord.js";
import { createCanvas, GifEncoder, Image } from "@napi-rs/canvas";

vi.mock("node:fs", async importOriginal => {
    const fs = await importOriginal<typeof import("node:fs")>();
    const { createCanvas } = await import("@napi-rs/canvas");
    const canvas = createCanvas(4, 4);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#806040";
    ctx.fillRect(0, 0, 2, 4);
    ctx.fillStyle = "rgba(255,0,0,0.3)";
    ctx.fillRect(2, 0, 1, 4);
    const image = canvas.toBuffer("image/png");
    return {
        ...fs,
        statSync: (path: string) => {
            if (["/Sootsqueak.png", "/Sootsqueak_Male.png", "/Sootsqueak_Pregnant.png", "/Gold Sootsqueak.webp", "/Gold Sootsqueak_Male.png", "/Mossprout_Male.png", "/Coinling.png"].some(name => path.endsWith(name))) {
                return { isFile: () => true, size: image.length, mtimeMs: 1 };
            }
            const error = new Error("Missing file") as NodeJS.ErrnoException;
            error.code = "ENOENT";
            throw error;
        },
        readFileSync: (path: string, ...args: Parameters<typeof fs.readFileSync> extends [string, ...infer R] ? R : never[]) =>
            typeof path === "string" && ["/Sootsqueak.png", "/Sootsqueak_Male.png", "/Sootsqueak_Pregnant.png", "/Gold Sootsqueak.webp", "/Gold Sootsqueak_Male.png", "/Mossprout_Male.png", "/Coinling.png"].some(name => path.endsWith(name))
                ? image : fs.readFileSync(path, ...args),
    };
});

test("uses pregnant artwork only when available and keeps variant render caches separate", async () => {
    expect(companionImage("sootsqueak", "F", true)?.path).toMatch(/\/Sootsqueak_Pregnant\.png$/);
    expect(companionImage("sootsqueak~gold", "F", true)?.path).toMatch(/\/Sootsqueak_Pregnant\.png$/);
    expect(companionImage("coinling", "F", true)).toBeUndefined();
    expect(companionImageUrl("sootsqueak~silver", "F", true))
        .toMatch(versionedPicture("/api/companions/image/sootsqueak~silver?gender=F&appearance=pregnant"));
    const normal = companionImageData("sootsqueak~silver", "F")?.attachment;
    const pregnant = companionImageData("sootsqueak~silver", "F", true)?.attachment;
    expect(pregnant).toBeInstanceOf(Buffer);
    expect(pregnant).not.toBe(normal);
    expect(companionImageData("sootsqueak~silver", "F", true)?.attachment).toBe(pregnant);
    const pregnantAvif = (await companionAnimationData("sootsqueak~silver", "avif", "F", true))?.attachment;
    const normalAvif = (await companionAnimationData("sootsqueak~silver", "avif", "F"))?.attachment;
    expect(pregnantAvif).not.toBe(normalAvif);
    expect((await companionAnimationData("sootsqueak~silver", "avif", "F", true))?.attachment).toBe(pregnantAvif);
});

import { companionAnimationData, companionImage, companionImageData, companionImageUrl, companionImageVersion, companionPortraitUrl, companionThumbnailData, renderCompanionVariant, setStoredCompanionImage } from "../src/resources/companionImages.js";
import { companionImageEmbeds, companionImageFiles } from "../src/bot/companionImages.js";
import { companionBattleView, newCompanionDuel } from "../src/game/companions/companionBattle.js";
import { versionedPicture } from "./pictureUrl.js";

function gifFrames(data: Buffer) {
    let offset = 13;
    if (data[10] & 0x80) offset += 3 * 2 ** ((data[10] & 7) + 1);
    const frames: Buffer[] = [];
    const delays: number[] = [];
    let delay = 0;
    while (offset < data.length) {
        const type = data[offset++];
        if (type === 0x3b) break;
        if (type === 0x21) {
            const label = data[offset++];
            if (label === 0xf9) delay = data.readUInt16LE(offset + 2);
            while (data[offset]) offset += 1 + data[offset];
            offset++;
        } else if (type === 0x2c) {
            const start = offset - 1;
            const flags = data[offset + 8];
            offset += 9;
            if (flags & 0x80) offset += 3 * 2 ** ((flags & 7) + 1);
            offset++;
            while (data[offset]) offset += 1 + data[offset];
            offset++;
            frames.push(data.subarray(start, offset));
            delays.push(delay);
        } else throw new Error(`Unexpected GIF block: ${type}`);
    }
    return { frames, delays };
}

describe("companion images", () => {
    test("keeps unchanged animations and invalidates only the changed species", async () => {
        const artwork = (color: string) => {
            const canvas = createCanvas(8, 8);
            const context = canvas.getContext("2d");
            context.fillStyle = color;
            context.fillRect(0, 0, 8, 8);
            return canvas.toBuffer("image/png");
        };
        const red = artwork("red");
        const blue = artwork("blue");
        expect(red.length).toBe(blue.length);
        expect(red.subarray(0, 32)).toEqual(blue.subarray(0, 32));
        try {
            setStoredCompanionImage("sootsqueak", "default", { data: red, extension: "png" });
            setStoredCompanionImage("coinling", "default", { data: artwork("green"), extension: "png" });
            const gif = companionImageData("sootsqueak~gold")?.attachment;
            const avif = (await companionAnimationData("sootsqueak~gold", "avif"))?.attachment;
            const otherGif = companionImageData("coinling~gold")?.attachment;
            const otherAvif = (await companionAnimationData("coinling~gold", "avif"))?.attachment;
            expect(gif).toBeInstanceOf(Buffer);
            expect(avif).toBeInstanceOf(Buffer);
            setStoredCompanionImage("sootsqueak", "default", { data: Buffer.from(red), extension: "png" });
            setStoredCompanionImage("sootsqueak", "male", null);
            setStoredCompanionImage("sootsqueak", "pregnant", null);
            expect(companionImageData("sootsqueak~gold")?.attachment).toBe(gif);
            expect((await companionAnimationData("sootsqueak~gold", "avif"))?.attachment).toBe(avif);

            blue.copy(red);
            setStoredCompanionImage("sootsqueak", "default", { data: red, extension: "png" });
            const updatedGif = companionImageData("sootsqueak~gold")?.attachment;
            const updatedAvif = (await companionAnimationData("sootsqueak~gold", "avif"))?.attachment;
            expect(updatedGif).not.toEqual(gif);
            expect(updatedAvif).not.toEqual(avif);
            expect(companionImageData("coinling~gold")?.attachment).toBe(otherGif);
            expect((await companionAnimationData("coinling~gold", "avif"))?.attachment).toBe(otherAvif);

            const changed = (await companionAnimationData("sootsqueak~gold", "avif"))?.attachment;
            setStoredCompanionImage("sootsqueak", "male", { data: artwork("green"), extension: "png" });
            expect((await companionAnimationData("sootsqueak~gold", "avif"))?.attachment).not.toBe(changed);
            const beforeRemoval = companionImageData("sootsqueak~gold")?.attachment;
            setStoredCompanionImage("sootsqueak", "male", null);
            expect(companionImageData("sootsqueak~gold")?.attachment).not.toBe(beforeRemoval);
        } finally {
            setStoredCompanionImage("sootsqueak", "default", null);
            setStoredCompanionImage("sootsqueak", "male", null);
            setStoredCompanionImage("coinling", "default", null);
        }
    }, 30_000);

    test("coalesces thumbnails, invalidates changed artwork and preserves animated sources", async () => {
        const canvas = createCanvas(208, 104);
        canvas.getContext("2d").fillRect(0, 0, 104, 104);
        const data = canvas.toBuffer("image/png");
        try {
            setStoredCompanionImage("sootsqueak", "default", { data, extension: "png" });
            const first = companionThumbnailData("sootsqueak");
            const second = companionThumbnailData("sootsqueak");
            const [thumbnail, shared] = await Promise.all([first, second]);
            expect(thumbnail).toBe(shared);
            setStoredCompanionImage("sootsqueak", "default", { data: Buffer.from(data), extension: "png" });
            expect(await companionThumbnailData("sootsqueak")).toBe(thumbnail);
            const gif = Buffer.from("GIF89a");
            setStoredCompanionImage("sootsqueak", "default", { data: gif, extension: "gif" });
            expect(await companionThumbnailData("sootsqueak")).toEqual({ data: gif, extension: "gif" });
            const apng = Buffer.concat([data, Buffer.from("acTL")]);
            setStoredCompanionImage("sootsqueak", "default", { data: apng, extension: "png" });
            expect(await companionThumbnailData("sootsqueak")).toEqual({ data: apng, extension: "png" });
            expect(await companionThumbnailData("sootsqueak~gold")).toBeUndefined();
        } finally {
            setStoredCompanionImage("sootsqueak", "default", null);
        }
    }, 30_000);

    test("finds species and variant artwork, falls back to the base, and rejects unknown keys", () => {
        expect(companionImage("sootsqueak")?.path).toMatch(/\/Sootsqueak\.png$/);
        expect(companionImage("sootsqueak~gold")?.path).toMatch(/\/Gold Sootsqueak\.webp$/);
        expect(companionImage("sootsqueak~silver")?.path).toMatch(/\/Sootsqueak\.png$/);
        expect(companionImageUrl("sootsqueak~silver")).toMatch(versionedPicture("/api/companions/image/sootsqueak~silver"));
        expect(companionImage("mossprout")).toBeUndefined();
        expect(companionImage("../Sootsqueak")).toBeUndefined();
    });

    test("selects male artwork and falls back without changing female or species images", async () => {
        expect(companionImage("sootsqueak", "M")?.path).toMatch(/\/Sootsqueak_Male\.png$/);
        expect(companionImage("sootsqueak", "F")?.path).toMatch(/\/Sootsqueak\.png$/);
        expect(companionImage("sootsqueak~gold", "M")?.path).toMatch(/\/Gold Sootsqueak_Male\.png$/);
        expect(companionImage("sootsqueak~silver", "M")?.path).toMatch(/\/Sootsqueak_Male\.png$/);
        expect(companionImage("mossprout", "M")?.path).toMatch(/\/Mossprout_Male\.png$/);
        expect(companionImage("mossprout", "F")).toBeUndefined();
        expect(companionImage("coinling", "M")?.path).toMatch(/\/Coinling\.png$/);
        expect(companionImageUrl("sootsqueak~silver", "M")).toMatch(versionedPicture("/api/companions/image/sootsqueak~silver?gender=M"));
        expect(companionImageUrl("sootsqueak", "F")).toMatch(versionedPicture("/api/companions/image/sootsqueak"));
        const male = companionImageData("sootsqueak~silver", "M")?.attachment;
        const female = companionImageData("sootsqueak~silver", "F")?.attachment;
        expect(male).toBeInstanceOf(Buffer);
        expect(female).toBeInstanceOf(Buffer);
        expect(male).not.toBe(female);
        expect(companionImageData("sootsqueak~silver", "M")?.attachment).toBe(male);
        const maleAvif = (await companionAnimationData("sootsqueak~silver", "avif", "M"))?.attachment;
        const femaleAvif = (await companionAnimationData("sootsqueak~silver", "avif", "F"))?.attachment;
        expect(maleAvif).not.toBe(femaleAvif);
        expect((await companionAnimationData("sootsqueak~silver", "avif", "M"))?.attachment).toBe(maleAvif);
        expect((await companionImageFiles("sootsqueak", "M"))[0].attachment).toMatch(/\/Sootsqueak_Male\.png$/);
        const teamImages = await companionImageEmbeds(new EmbedBuilder(), [
            { key: "sootsqueak", name: "Male", gender: "M" },
            { key: "sootsqueak", name: "Female", gender: "F" },
        ]);
        expect(teamImages.files.map(file => file.name)).toEqual(["companions.png"]);
    });

    test("attaches artwork for every pictured Discord list entry", async () => {
        const artwork = createCanvas(8, 8).toBuffer("image/png");
        setStoredCompanionImage("sootsqueak", "default", { data: artwork, extension: "png" });
        try {
            const embed = new EmbedBuilder().setFooter({ text: "Page 1" });
            const result = await companionImageEmbeds(embed, [
                { key: "mossprout", name: "Mossprout" },
                { key: "sootsqueak", name: "Sootsqueak" },
                { key: "sootsqueak~gold", name: "Gold Sootsqueak" },
            ]);
            expect(result.files.map(file => file.name)).toEqual(["companions.png"]);
            expect(result.embeds).toHaveLength(1);
            expect(result.embeds[0].data.image?.url).toBe("attachment://companions.png");
            const single = await companionImageEmbeds(new EmbedBuilder(), [{ key: "sootsqueak", name: "Sootsqueak" }]);
            expect(single.embeds[0].data.thumbnail?.url).toMatch(/^attachment:\/\/companion-0\./);
            expect(await companionImageFiles("mossprout")).toEqual([]);
        } finally {
            setStoredCompanionImage("sootsqueak", "default", null);
        }
    });

    test("renders distinct animated overlays while preserving transparent pixels and the base image", async () => {
        const source = createCanvas(64, 64);
        const context = source.getContext("2d");
        context.fillStyle = "#806040";
        context.fillRect(0, 0, 32, 64);
        const original = source.toBuffer("image/png");
        const pixels = (data: Buffer, x: number) => {
            const image = new Image();
            image.src = data;
            const canvas = createCanvas(image.width, image.height);
            const ctx = canvas.getContext("2d");
            ctx.drawImage(image, 0, 0);
            return [...ctx.getImageData(x, 20, 1, 1).data];
        };
        const colors = (["silver", "gold", "shimmering", "rainbow"] as const).map(variant => {
            const rendered = renderCompanionVariant(original, variant);
            expect(rendered.subarray(0, 6).toString()).toBe("GIF89a");
            const animation = gifFrames(rendered);
            expect(animation.frames).toHaveLength(40);
            expect(animation.delays).toEqual(Array(40).fill(4));
            expect(new Set(animation.frames.map(frame => frame.toString("base64"))).size).toBeGreaterThan(12);
            expect(rendered.includes(Buffer.from("NETSCAPE2.0"))).toBe(true);
            expect(pixels(rendered, 48)[3]).toBe(0);
            expect(pixels(rendered, 20)[3]).toBe(255);
            return pixels(rendered, 20).join(",");
        });
        expect(new Set(colors).size).toBe(4);
        expect(colors).not.toContain(pixels(original, 20).join(","));
        expect(typeof companionImageData("sootsqueak")?.attachment).toBe("string");
        const rendered = companionImageData("sootsqueak~silver")?.attachment;
        expect(rendered).toBeInstanceOf(Buffer);
        const avif = await companionAnimationData("sootsqueak~silver");
        expect((await companionImageFiles("sootsqueak~silver"))[0].attachment).toBe(avif?.attachment);
        expect((await companionImageFiles("sootsqueak~silver"))[0].name).toBe("companion.avif");
        expect(companionImageData("sootsqueak~silver")?.attachment).toBe(rendered);
        expect(companionImageData("mossprout~silver")).toBeUndefined();
    });

    test("keeps the event loop responsive during cold variant generation", async () => {
        const canvas = createCanvas(448, 448);
        const context = canvas.getContext("2d");
        context.fillStyle = `#${Math.floor(Math.random() * 0x1000000).toString(16).padStart(6, "0")}`;
        context.fillRect(0, 0, canvas.width, canvas.height);
        const artwork = canvas.toBuffer("image/png");
        try {
            setStoredCompanionImage("sootsqueak", "default", { data: artwork, extension: "png" });
            const start = performance.now();
            const rendering = companionAnimationData("sootsqueak~gold", "gif");
            expect(performance.now() - start).toBeLessThan(100);
            const result = await rendering;
            if (!Buffer.isBuffer(result?.attachment)) throw new Error("Missing rendered GIF");
            expect(result.attachment.subarray(0, 6).toString()).toBe("GIF89a");
        } finally {
            setStoredCompanionImage("sootsqueak", "default", null);
        }
    }, 30_000);

    test("encodes animated AVIF, WebP and APNG without losing partial alpha", async () => {
        const source = createCanvas(4, 4);
        const context = source.getContext("2d");
        context.fillStyle = "#806040";
        context.fillRect(0, 0, 2, 4);
        context.fillStyle = "rgba(255,0,0,0.3)";
        context.fillRect(2, 0, 1, 4);
        setStoredCompanionImage("sootsqueak", "default", { data: source.toBuffer("image/png"), extension: "png" });
        try {
            for (const format of ["avif", "webp", "apng"] as const) {
                const result = await companionAnimationData("sootsqueak~silver", format);
                expect(result?.extension).toBe(format);
                const data = result?.attachment;
                expect(data).toBeInstanceOf(Buffer);
                if (!Buffer.isBuffer(data)) throw new Error("Missing encoded animation");
                const image = new Image();
                image.src = data;
                const canvas = createCanvas(image.width, image.height);
                const ctx = canvas.getContext("2d");
                ctx.drawImage(image, 0, 0);
                expect(ctx.getImageData(2, 1, 1, 1).data[3]).toBe(77);
                expect(ctx.getImageData(3, 1, 1, 1).data[3]).toBe(0);
                if (format === "avif") {
                    const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries",
                        "stream=nb_frames", "-of", "default=noprint_wrappers=1:nokey=1", "-i", "pipe:0"], { input: data });
                    expect(probe.status, probe.stderr.toString()).toBe(0);
                    expect(probe.stdout.toString().trim().split(/\s+/)).toContain("40");
                } else if (format === "webp") {
                    expect(data.includes(Buffer.from("ANIM"))).toBe(true);
                    expect(data.includes(Buffer.from("ANMF"))).toBe(true);
                } else {
                    const control = data.indexOf(Buffer.from("acTL"));
                    expect(control).toBeGreaterThan(0);
                    expect(data.readUInt32BE(control + 4)).toBe(40);
                }
            }
        } finally {
            setStoredCompanionImage("sootsqueak", "default", null);
        }
    });

    test("battle views expose artwork only for revealed companions", () => {
        const battle = newCompanionDuel(["sootsqueak"], ["mossprout", "sootsqueak"]);
        const view = companionBattleView(battle);
        expect(view.player.team[0].imageUrl).toMatch(versionedPicture("/api/companions/image/sootsqueak"));
        expect(view.player.team[0].thumbnailUrl).toMatch(versionedPicture("/api/companions/thumbnail/sootsqueak?size=288"));
        expect(view.bot.team[1]).toBeNull();
    });

    test("battle images retain the gender of individual copies", () => {
        const male = { id: "1", key: "sootsqueak", gender: "M" as const, potential: { HP: 1, DMG: 1, DEF: 1, SPD: 1, CRIT: 1 } };
        const female = { ...male, id: "2", gender: "F" as const };
        const view = companionBattleView(newCompanionDuel([male], [female]));
        expect(view.player.team[0].imageUrl).toMatch(versionedPicture("/api/companions/image/sootsqueak?gender=M"));
        expect(view.player.team[0].thumbnailUrl).toMatch(versionedPicture("/api/companions/thumbnail/sootsqueak?gender=M&size=288"));
        expect(view.bot.team[0]?.imageUrl).toMatch(versionedPicture("/api/companions/image/sootsqueak"));
        expect(view.bot.team[0]?.thumbnailUrl).toMatch(versionedPicture("/api/companions/thumbnail/sootsqueak?size=288"));
        const variant = companionBattleView(newCompanionDuel(["sootsqueak~silver"], ["coinling"]));
        expect(variant.player.team[0].imageUrl).toMatch(versionedPicture("/api/companions/image/sootsqueak~silver"));
        expect(variant.player.team[0]).not.toHaveProperty("thumbnailUrl");
        const missing = companionBattleView(newCompanionDuel(["mossprout"], ["coinling"]));
        expect(missing.player.team[0]).not.toHaveProperty("imageUrl");
        expect(missing.player.team[0]).not.toHaveProperty("thumbnailUrl");
    });

    test("does not turn faint transparent edge pixels into opaque GIF artifacts", () => {
        const source = createCanvas(120, 40);
        const ctx = source.getContext("2d");
        ctx.fillStyle = "rgba(255,0,0,0.03)";
        ctx.fillRect(0, 0, 40, 40);
        ctx.fillStyle = "rgba(255,0,0,0.3)";
        ctx.fillRect(40, 0, 40, 40);
        ctx.fillStyle = "rgba(255,0,0,0.8)";
        ctx.fillRect(80, 0, 40, 40);
        for (const variant of ["silver", "gold", "shimmering", "rainbow"] as const) {
            const image = new Image();
            image.src = renderCompanionVariant(source.toBuffer("image/png"), variant);
            const decoded = createCanvas(120, 40);
            const decodedCtx = decoded.getContext("2d");
            decodedCtx.drawImage(image, 0, 0);
            expect(decodedCtx.getImageData(20, 20, 1, 1).data[3]).toBe(0);
            expect(decodedCtx.getImageData(60, 20, 1, 1).data[3]).toBe(0);
            expect(decodedCtx.getImageData(100, 20, 1, 1).data[3]).toBe(255);
        }
    });

    test("uses a moving silver sheen, localized gold and shimmering glints, and shifting rainbow colors", () => {
        const source = createCanvas(96, 96);
        const ctx = source.getContext("2d");
        ctx.fillStyle = "#806040";
        ctx.fillRect(0, 0, 96, 96);
        const addFrame = vi.spyOn(GifEncoder.prototype, "addFrame");
        try {
            const changes = (variant: "silver" | "gold" | "shimmering" | "rainbow") => {
                addFrame.mockClear();
                renderCompanionVariant(source.toBuffer("image/png"), variant);
                const first = addFrame.mock.calls[10][0], second = addFrame.mock.calls[20][0];
                let count = 0;
                for (let i = 0; i < first.length; i += 4) {
                    if (Math.abs(first[i] - second[i]) + Math.abs(first[i + 1] - second[i + 1])
                        + Math.abs(first[i + 2] - second[i + 2]) > 30) count++;
                }
                return count;
            };
            const silver = changes("silver"), gold = changes("gold");
            const shimmering = changes("shimmering"), rainbow = changes("rainbow");
            expect(silver).toBeGreaterThan(96 * 96 / 2);
            expect(gold).toBeGreaterThan(0);
            expect(shimmering).toBeGreaterThan(0);
            expect(gold).toBeLessThan(96 * 96 / 4);
            expect(shimmering).toBeLessThan(96 * 96 / 4);
            expect(rainbow).toBeGreaterThan(96 * 96 * 0.9);
        } finally {
            addFrame.mockRestore();
        }
    });
});

test("portraits use a screen-sized image, and animated variants keep their own", async () => {
    expect(companionPortraitUrl("sootsqueak")).toMatch(versionedPicture("/api/companions/thumbnail/sootsqueak?size=720"));
    expect(companionPortraitUrl("sootsqueak", "M")).toMatch(versionedPicture("/api/companions/thumbnail/sootsqueak?gender=M&size=720"));
    expect(companionPortraitUrl("sootsqueak", "F", true)).toMatch(versionedPicture("/api/companions/thumbnail/sootsqueak?gender=F&appearance=pregnant&size=720"));
    expect(companionPortraitUrl("sootsqueak~gold", "M")).toMatch(versionedPicture("/api/companions/image/sootsqueak~gold?gender=M"));
    expect(companionPortraitUrl("missing")).toBeUndefined();
    const portrait = await companionThumbnailData("sootsqueak", undefined, false, 720);
    expect(portrait?.extension).toBe("webp");
    expect(portrait!.data.length).toBeGreaterThan(32 * 1024);
    expect(portrait!.data.length).toBeLessThan(150_000);
    expect(portrait!.data.readUInt32LE(4)).toBe(portrait!.data.length - 8);
}, 30_000);

test("a picture's version follows its contents and only changes for the replaced picture", () => {
    const original = companionImageVersion("sootsqueak");
    const male = companionImageVersion("sootsqueak", "M");
    expect(original).toMatch(/^[0-9a-f]{16}$/);
    expect(companionImageVersion("sootsqueak~gold")).toBe(original);
    expect(companionImageVersion("missing")).toBeUndefined();
    try {
        setStoredCompanionImage("sootsqueak", "default", { data: Buffer.from("first"), extension: "png" });
        const first = companionImageVersion("sootsqueak");
        expect(first).not.toBe(original);
        expect(companionImageUrl("sootsqueak")).toBe(`/api/companions/image/sootsqueak?v=${first}`);
        setStoredCompanionImage("sootsqueak", "default", { data: Buffer.from("second"), extension: "png" });
        expect(companionImageVersion("sootsqueak")).not.toBe(first);
        setStoredCompanionImage("sootsqueak", "default", { data: Buffer.from("first"), extension: "png" });
        expect(companionImageVersion("sootsqueak")).toBe(first);
        expect(companionImageVersion("sootsqueak", "M")).toBe(male);
    } finally {
        setStoredCompanionImage("sootsqueak", "default", null);
    }
    expect(companionImageVersion("sootsqueak")).toBe(original);
});
