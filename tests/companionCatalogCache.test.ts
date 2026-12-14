import { createCanvas } from "@napi-rs/canvas";
import { expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../src/core/database.js", () => ({ getPool: () => ({ query: mocks.query }) }));

import { refreshCompanionCatalog } from "../src/game/companions/companionCatalog.js";
import { companionAnimationData, companionImageData, setStoredCompanionImage } from "../src/resources/companionImages.js";
import { companions } from "../src/resources/companions.js";

test("polls metadata and loads full artwork only for changed catalog rows", async () => {
    const canvas = createCanvas(8, 8);
    canvas.getContext("2d").fillRect(0, 0, 8, 8);
    const firstData = canvas.toBuffer("image/png");
    canvas.getContext("2d").fillStyle = "red";
    canvas.getContext("2d").fillRect(0, 0, 8, 8);
    const changedData = canvas.toBuffer("image/png");
    let updatedAt = new Date("2026-01-01T00:00:00Z");
    let data = firstData;
    const row = () => ({
        key: "mossprout", definition: companions.mossprout, updated_at: updatedAt,
        default_image: Buffer.from(data), default_extension: "png",
        male_image: null, male_extension: null, pregnant_image: null, pregnant_extension: null,
    });
    mocks.query.mockImplementation(async (sql: string) => {
        if (sql.includes("SELECT key, updated_at")) return { rows: [{ key: "mossprout", updated_at: updatedAt }] };
        if (sql.includes("WHERE key = ANY")) return { rows: [row()] };
        return { rows: [row()] };
    });
    try {
        await refreshCompanionCatalog();
        const gif = companionImageData("mossprout~gold")?.attachment;
        const firstAnimation = await companionAnimationData("mossprout~gold", "avif");
        mocks.query.mockClear();

        await refreshCompanionCatalog();
        expect(mocks.query).toHaveBeenCalledOnce();
        expect(mocks.query.mock.calls[0][0]).toContain("SELECT key, updated_at");
        expect(mocks.query.mock.calls[0][0]).not.toContain("default_image");
        expect(companionImageData("mossprout~gold")?.attachment).toBe(gif);
        expect((await companionAnimationData("mossprout~gold", "avif"))?.attachment).toBe(firstAnimation?.attachment);

        data = changedData;
        updatedAt = new Date("2026-01-01T00:00:10Z");
        await refreshCompanionCatalog();
        expect(mocks.query).toHaveBeenCalledTimes(3);
        expect(mocks.query.mock.calls[2][1]).toEqual([["mossprout"]]);
        expect(companionImageData("mossprout~gold")?.attachment).not.toBe(gif);
        expect((await companionAnimationData("mossprout~gold", "avif"))?.attachment).not.toBe(firstAnimation?.attachment);

        mocks.query.mockRejectedValueOnce(new Error("Temporary database failure"));
        await expect(refreshCompanionCatalog()).rejects.toThrow("Temporary database failure");
        mocks.query.mockResolvedValueOnce({ rows: [{ key: "mossprout", updated_at: updatedAt }] });
        await expect(refreshCompanionCatalog()).resolves.toBeUndefined();
    } finally {
        setStoredCompanionImage("mossprout", "default", null);
    }
}, 30_000);
