import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createCanvas } from "@napi-rs/canvas";
import { afterEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    hash: "",
    result: Buffer.from("prebuilt thumbnail"),
    largeResult: Buffer.from("large prebuilt thumbnail"),
    error: null as Error | null,
}));

vi.mock("node:fs/promises", async importOriginal => {
    const original = await importOriginal<typeof import("node:fs/promises")>();
    return {
        ...original,
        readFile: async (path: string) => {
            const small = path.endsWith(`/${mocks.hash}.webp`);
            const large = path.endsWith(`/${mocks.hash}-288.webp`);
            if (small || large) {
                if (mocks.error) throw mocks.error;
                return large ? mocks.largeResult : mocks.result;
            }
            return original.readFile(path);
        },
    };
});

vi.mock("node:child_process", async importOriginal => {
    const original = await importOriginal<typeof import("node:child_process")>();
    return { ...original, spawn: vi.fn(original.spawn) };
});

import { companionThumbnailData, setStoredCompanionImage } from "../src/resources/companionImages.js";

function artwork(color: string): Buffer {
    const canvas = createCanvas(208, 104);
    const context = canvas.getContext("2d");
    context.fillStyle = color;
    context.fillRect(0, 0, 104, 104);
    return canvas.toBuffer("image/png");
}

afterEach(() => {
    setStoredCompanionImage("mossprout", "default", null);
    mocks.error = null;
    vi.mocked(spawn).mockClear();
});

test("uses a prebuilt thumbnail only when the source bytes match", async () => {
    const original = artwork("red");
    mocks.hash = createHash("sha256").update(original).digest("hex");
    setStoredCompanionImage("mossprout", "default", { data: original, extension: "png" });
    expect(await companionThumbnailData("mossprout")).toEqual({ data: mocks.result, extension: "webp" });
    expect(await companionThumbnailData("mossprout", "F", false, 288)).toEqual({ data: mocks.largeResult, extension: "webp" });
    expect(await companionThumbnailData("mossprout")).toEqual({ data: mocks.result, extension: "webp" });
    expect(spawn).not.toHaveBeenCalled();

    setStoredCompanionImage("mossprout", "default", { data: artwork("blue"), extension: "png" });
    const updated = await companionThumbnailData("mossprout");
    expect(updated?.extension).toBe("webp");
    expect(updated?.data.subarray(0, 4).toString()).toBe("RIFF");
    expect(spawn).toHaveBeenCalledOnce();
}, 30_000);

test("surfaces prebuilt thumbnail read errors instead of masking them", async () => {
    const original = artwork("green");
    mocks.hash = createHash("sha256").update(original).digest("hex");
    mocks.error = Object.assign(new Error("Cannot read prebuilt thumbnail"), { code: "EACCES" });
    setStoredCompanionImage("mossprout", "default", { data: original, extension: "png" });
    await expect(companionThumbnailData("mossprout")).rejects.toThrow("Cannot read prebuilt thumbnail");
    expect(spawn).not.toHaveBeenCalled();
});
