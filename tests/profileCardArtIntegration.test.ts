import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { randomFillSync } from "node:crypto";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import express from "express";
import type { Server } from "node:http";

const mocks = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("../src/web/auth.js", () => ({ loadSession: mocks.session }));

const databaseUrl = process.env.PROFILE_ART_TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)("profile card art PostgreSQL", () => {
    let db: typeof import("../src/core/database.js");
    let art: typeof import("../src/game/players/profileCardArt.js");
    let server: Server;
    let url: string;
    const headers = { "Content-Type": "image/png", "X-Requested-With": "XMLHttpRequest" };
    const mutation = { "X-Requested-With": "XMLHttpRequest" };
    const png = () => {
        const canvas = createCanvas(200, 200);
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "red";
        ctx.fillRect(0, 0, 200, 200);
        return canvas.toBuffer("image/png");
    };

    beforeAll(async () => {
        process.env.POSTGRES_URL = databaseUrl;
        process.env.REDIS_URL = "redis://127.0.0.1:1";
        process.env.PROFILE_ART_MODERATOR_IDS = "99";
        db = await import("../src/core/database.js");
        art = await import("../src/game/players/profileCardArt.js");
        await db.initDatabase();
        const router = (await import("../src/api/profileCardArt.js")).default;
        const app = express();
        app.use("/art", router);
        server = app.listen(0);
        await new Promise<void>(resolve => server.once("listening", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing test server address");
        url = `http://127.0.0.1:${address.port}/art`;
    });
    afterAll(async () => {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        await db.pool.end();
    });
    beforeEach(async () => {
        await db.pool.query("TRUNCATE profile_card_art");
        mocks.session.mockReset().mockResolvedValue({ id: "1" });
    });

    test("keeps uploads private and applies only the latest approved image", async () => {
        expect((await fetch(`${url}/me`, { method: "PUT", headers: { "Content-Type": "image/png" }, body: png() })).status).toBe(400);
        expect((await fetch(`${url}/me`, { method: "PUT", headers, body: png() })).status).toBe(200);
        expect(await art.getApprovedProfileArt("1")).toBeNull();
        expect((await fetch(`${url}/review`)).status).toBe(403);
        const row = (await db.pool.query("SELECT pending_id FROM profile_card_art WHERE user_id = '1'")).rows[0];
        expect((await fetch(`${url}/review/${row.pending_id}/image`)).status).toBe(403);
        mocks.session.mockResolvedValue({ id: "2" });
        expect((await fetch(`${url}/me/image?kind=pending`)).status).toBe(404);
        mocks.session.mockResolvedValue({ id: "99" });
        const list = await (await fetch(`${url}/review`)).json();
        expect(list.submissions).toHaveLength(1);
        expect(list.submissions[0].pending_id).toBe(row.pending_id);
        const preview = await fetch(`${url}/review/${row.pending_id}/image`);
        expect(preview.headers.get("cache-control")).toBe("no-store");
        const image = await loadImage(Buffer.from(await preview.arrayBuffer()));
        expect([image.width, image.height]).toEqual([1100, 500]);
        expect((await fetch(`${url}/review/${row.pending_id}/approve`, { method: "POST", headers: mutation })).status).toBe(200);
        expect(await art.getApprovedProfileArt("1")).not.toBeNull();
        mocks.session.mockResolvedValue({ id: "1" });
        await fetch(`${url}/me`, { method: "PUT", headers, body: png() });
        const second = (await db.pool.query("SELECT pending_id FROM profile_card_art WHERE user_id = '1'")).rows[0].pending_id;
        await fetch(`${url}/me`, { method: "PUT", headers, body: png() });
        expect(await art.getApprovedProfileArt("1")).not.toBeNull();
        mocks.session.mockResolvedValue({ id: "99" });
        expect((await fetch(`${url}/review/${second}/approve`, { method: "POST", headers: mutation })).status).toBe(409);
        const latest = (await db.pool.query("SELECT pending_id FROM profile_card_art WHERE user_id = '1'")).rows[0].pending_id;
        expect((await fetch(`${url}/review/${latest}/reject`, { method: "POST", headers: mutation })).status).toBe(200);
        expect(await art.getApprovedProfileArt("1")).not.toBeNull();
        mocks.session.mockResolvedValue({ id: "1" });
        expect(await (await fetch(`${url}/me`)).json()).toMatchObject({ status: "rejected", approved: true });
        expect((await fetch(`${url}/me`, { method: "DELETE", headers: mutation })).status).toBe(200);
        expect(await art.getApprovedProfileArt("1")).toBeNull();
    });

    test("rejects bad images, enforces moderator configuration, and allows revocation", async () => {
        expect((await fetch(`${url}/me`, { method: "PUT", headers, body: Buffer.from("not a PNG") })).status).toBe(400);
        expect((await fetch(`${url}/me`, { method: "PUT", headers, body: Buffer.alloc(10 * 1024 * 1024 + 1) })).status).toBe(413);
        const tooLarge = png();
        tooLarge.writeUInt32BE(5000, 16);
        expect((await fetch(`${url}/me`, { method: "PUT", headers, body: tooLarge })).status).toBe(400);
        process.env.PROFILE_ART_MODERATOR_IDS = "";
        expect((await fetch(`${url}/me`, { method: "PUT", headers, body: png() })).status).toBe(503);
        process.env.PROFILE_ART_MODERATOR_IDS = "99";
        await fetch(`${url}/me`, { method: "PUT", headers, body: png() });
        const id = (await db.pool.query("SELECT pending_id FROM profile_card_art WHERE user_id = '1'")).rows[0].pending_id;
        mocks.session.mockResolvedValue({ id: "99" });
        expect((await fetch(`${url}/review/${id}/approve`, { method: "POST" })).status).toBe(400);
        await fetch(`${url}/review/${id}/approve`, { method: "POST", headers: mutation });
        expect((await fetch(`${url}/review/approved/1`, { method: "DELETE", headers: mutation })).status).toBe(200);
        expect(await art.getApprovedProfileArt("1")).toBeNull();
        mocks.session.mockResolvedValue(null);
        expect((await fetch(`${url}/review`)).status).toBe(401);
    });

    test("accepts valid PNG artwork close to the 10 MB limit", async () => {
        const canvas = createCanvas(2048, 1450);
        const ctx = canvas.getContext("2d");
        const pixels = ctx.createImageData(canvas.width, canvas.height);
        randomFillSync(pixels.data);
        for (let i = 3; i < pixels.data.length; i += 4) pixels.data[i] = 255;
        ctx.putImageData(pixels, 0, 0);
        const image = canvas.toBuffer("image/png");
        expect(image.length).toBeGreaterThan(9 * 1024 * 1024);
        expect(image.length).toBeLessThan(10 * 1024 * 1024);
        expect((await fetch(`${url}/me`, { method: "PUT", headers, body: image })).status).toBe(200);
        expect((await (await fetch(`${url}/me`)).json()).status).toBe("pending");
    });

    test.each(["image/jpeg", "image/webp"] as const)("reviews and approves uploaded %s as PNG", async type => {
        const canvas = createCanvas(200, 100);
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "red";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        const upload = await fetch(`${url}/me`, {
            method: "PUT", headers: { ...headers, "Content-Type": type }, body: canvas.toBuffer(type),
        });
        expect(upload.status).toBe(200);
        expect(await art.getApprovedProfileArt("1")).toBeNull();
        const id = (await db.pool.query("SELECT pending_id FROM profile_card_art WHERE user_id = '1'")).rows[0].pending_id;
        mocks.session.mockResolvedValue({ id: "99" });
        const preview = await fetch(`${url}/review/${id}/image`);
        expect(preview.headers.get("content-type")).toMatch(/^image\/png/);
        const image = await loadImage(Buffer.from(await preview.arrayBuffer()));
        expect([image.width, image.height]).toEqual([1100, 500]);
        expect((await fetch(`${url}/review/${id}/approve`, { method: "POST", headers: mutation })).status).toBe(200);
        expect((await art.getApprovedProfileArt("1"))?.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    });

    test("privately previews the real card before submission and while pending", async () => {
        await db.pool.query(
            "INSERT INTO players (id, data) VALUES ('1', $1::jsonb) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data",
            [JSON.stringify({ name: "Hero", level: 1, experience: 45, equippedCompanions: ["retired"] })],
        );
        expect((await fetch(`${url}/me/card`, { method: "POST", headers: { "Content-Type": "image/png" }, body: png() })).status).toBe(400);
        const preview = await fetch(`${url}/me/card`, { method: "POST", headers, body: png() });
        expect(preview.status).toBe(200);
        expect(preview.headers.get("content-type")).toMatch(/^image\/gif/);
        expect(preview.headers.get("cache-control")).toBe("no-store");
        const previewBytes = Buffer.from(await preview.arrayBuffer());
        const image = await loadImage(previewBytes);
        expect([image.width, image.height]).toEqual([1100, 500]);
        const { default: Player } = await import("../src/classes/Player.js");
        const { profileImage } = await import("../src/bot/ledgerImages.js");
        const { getProfileBadges } = await import("../src/game/players/profileBadges.js");
        expect(previewBytes).toEqual(profileImage(
            new Player("Hero", "1", { level: 1, experience: 45, equippedCompanions: ["retired"] }),
            [{ key: "retired" }], art.normalizeProfileArt(png()), await getProfileBadges("1"),
        ));
        expect((await db.pool.query("SELECT COUNT(*)::int AS count FROM profile_card_art")).rows[0].count).toBe(0);
        expect((await fetch(`${url}/me/card?kind=active`)).status).toBe(200);
        expect((await fetch(`${url}/me`, { method: "PUT", headers, body: png() })).status).toBe(200);
        const pending = await fetch(`${url}/me/card?kind=pending`);
        expect(Buffer.from(await pending.arrayBuffer())).toEqual(previewBytes);
        expect(await art.getApprovedProfileArt("1")).toBeNull();
        mocks.session.mockResolvedValue({ id: "2" });
        expect((await fetch(`${url}/me/card?kind=pending`)).status).toBe(404);
        mocks.session.mockResolvedValue(null);
        expect((await fetch(`${url}/me/card?kind=active`)).status).toBe(401);
    });
});
