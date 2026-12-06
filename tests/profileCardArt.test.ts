import { describe, expect, test, vi } from "vitest";
import { createCanvas, loadImage } from "@napi-rs/canvas";

vi.mock("../src/core/database.js", () => ({ getPool: vi.fn() }));
import { normalizeProfileArt } from "../src/game/players/profileCardArt.js";

function artwork(type: "image/png" | "image/jpeg" | "image/webp"): Buffer {
    const canvas = createCanvas(200, 100);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "red";
    ctx.fillRect(0, 0, 100, 100);
    ctx.fillStyle = "blue";
    ctx.fillRect(100, 0, 100, 100);
    return canvas.toBuffer(type);
}

function extendedWebp(): Buffer {
    return artwork("image/webp");
}

describe("profile card artwork formats", () => {
    test.each(["image/png", "image/jpeg", "image/webp"] as const)("normalizes %s to the reviewed PNG", async type => {
        const output = normalizeProfileArt(artwork(type));
        expect(output.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        const image = await loadImage(output);
        expect([image.width, image.height]).toEqual([1100, 500]);
        const canvas = createCanvas(1100, 500);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        const left = ctx.getImageData(100, 250, 1, 1).data;
        const right = ctx.getImageData(1000, 250, 1, 1).data;
        expect(left[0]).toBeGreaterThan(left[2] + 150);
        expect(right[2]).toBeGreaterThan(right[0] + 150);
    });

    test.each(["jpeg", "webp"] as const)("applies %s EXIF orientation before cropping", async type => {
        const tiff = Buffer.from("49492a0008000000010012010300010000000600000000000000", "hex");
        let input: Buffer;
        if (type === "jpeg") {
            const jpeg = artwork("image/jpeg");
            const exif = Buffer.concat([Buffer.from("ffe10022457869660000", "hex"), tiff]);
            input = Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]);
        } else {
            const webp = artwork("image/webp");
            const chunk = Buffer.alloc(8 + tiff.length + tiff.length % 2);
            chunk.write("EXIF");
            chunk.writeUInt32LE(tiff.length, 4);
            tiff.copy(chunk, 8);
            input = Buffer.concat([webp, chunk]);
            input[20] |= 0x08;
            input.writeUInt32LE(input.length - 8, 4);
        }
        const image = await loadImage(normalizeProfileArt(input));
        const canvas = createCanvas(1100, 500);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        const top = ctx.getImageData(550, 20, 1, 1).data;
        const bottom = ctx.getImageData(550, 480, 1, 1).data;
        expect(top[0]).toBeGreaterThan(top[2] + 100);
        expect(bottom[2]).toBeGreaterThan(bottom[0] + 100);
    });

    test("validates extended WebP frame dimensions and rejects animation", () => {
        const extended = extendedWebp();
        expect(() => normalizeProfileArt(extended)).not.toThrow();
        const spoofed = Buffer.from(extended);
        spoofed.writeUIntLE(198, 24, 3);
        expect(() => normalizeProfileArt(spoofed)).toThrow();
        const animated = Buffer.from(extended);
        animated[20] |= 0x02;
        expect(() => normalizeProfileArt(animated)).toThrow(/animated/i);
        expect(() => normalizeProfileArt(extended.subarray(0, extended.length - 1))).toThrow();
    });

    test("accepts lossless WebP", async () => {
        const lossless = Buffer.from("UklGRhwAAABXRUJQVlA4TA8AAAAvD8ADAAcQ9Y/+ByKi/wEA", "base64");
        const image = await loadImage(normalizeProfileArt(lossless));
        expect([image.width, image.height]).toEqual([1100, 500]);
    });

    test("rejects unsupported, malformed, and oversized images", () => {
        expect(() => normalizeProfileArt(Buffer.from("not an image"))).toThrow();
        expect(() => normalizeProfileArt(Buffer.from("GIF89a", "ascii"))).toThrow();
        const oversized = createCanvas(4097, 1).toBuffer("image/jpeg");
        expect(() => normalizeProfileArt(oversized)).toThrow(/dimensions/i);
    });
});
