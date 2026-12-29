import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { statSync } from "node:fs";
import { companionImage } from "../src/resources/companionImages.js";

const profiles = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("../src/web/discordProfile.js", () => ({ getDiscordProfile: profiles.get }));
const identity = vi.hoisted(() => ({ names: vi.fn(async () => new Map<string, string>()) }));
vi.mock("../src/web/anonymousPlayers.js", () => ({ anonymousName: "Anonymous", anonymousNames: identity.names }));
import creditsRouter from "../src/api/routes/credits.js";
import { versionedPicture } from "./pictureUrl.js";

let server: Server;
let url: string;
const developer = "123456789012345678";
const artist = "234567890123456789";

beforeAll(async () => {
    const app = express();
    app.use("/api/credits", creditsRouter);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    url = `http://127.0.0.1:${address.port}/api/credits`;
});

afterAll(async () => {
    vi.unstubAllEnvs();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

beforeEach(() => {
    vi.stubEnv("DEVELOPER_ID", developer);
    vi.stubEnv("ARTIST_ID", artist);
    profiles.get.mockReset();
});

async function expectSmallBadge(path: string) {
    const response = await fetch(`${url}/${path}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("cache-control")).toBe("public, max-age=86400");
    const image = Buffer.from(await response.arrayBuffer());
    expect(image.subarray(8, 12).toString()).toBe("WEBP");
    expect(image.readUInt32LE(4) + 8).toBe(image.length);
    expect(image.length).toBeLessThan(40_000);
}

describe("credits API", () => {
    test.each(["developer-badge", "artist-badge"])("serves the %s", expectSmallBadge);

    test.each([
        ["money", 1], ["money", 2], ["money", 3],
        ["xp", 1], ["xp", 2], ["xp", 3],
    ])("serves the %s rank %i badge", async (category, rank) => {
        await expectSmallBadge(`${category}-rank-${rank}-badge`);
    });

    test("hides the Discord profile of an anonymous person", async () => {
        identity.names.mockResolvedValueOnce(new Map([[developer, "Shadow"]]));
        profiles.get.mockResolvedValue(null);
        const body = await (await fetch(url)).json() as { people: { profile: unknown }[] };
        expect(body.people[0].profile).toEqual({ username: null, displayName: "Shadow", avatarUrl: null });
        expect(profiles.get.mock.calls).toEqual([[artist]]);
    });

    test("returns configured roles and only unique existing companion artwork", async () => {
        const profile = { username: "developer", displayName: "Developer Name", avatarUrl: "https://cdn.discordapp.com/avatar.png" };
        profiles.get.mockImplementation(async (id: string) => id === developer ? profile : null);
        const response = await fetch(url);
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        const body = await response.json() as {
            people: unknown[];
            artwork: { name: string; imageUrl: string; href: string }[];
        };
        expect(body.people).toEqual([
            { role: "Developer", configured: true, profile, profileUrl: `/profile?id=${developer}` },
            { role: "Artist", configured: true, profile: null, profileUrl: `/profile?id=${artist}` },
        ]);
        expect(profiles.get.mock.calls).toEqual([[developer], [artist]]);
        expect(body.artwork.length).toBeGreaterThan(0);
        const paths = body.artwork.map(art => {
            expect(art.name).toBeTruthy();
            const imageUrl = new URL(art.imageUrl, url);
            expect(imageUrl.pathname).toMatch(/^\/api\/companions\/thumbnail\//);
            expect(imageUrl.searchParams.get("size")).toBe("288");
            const key = decodeURIComponent(imageUrl.pathname.split("/").pop()!);
            expect(art.href).toBe(`/companion?key=${encodeURIComponent(key)}`);
            const image = companionImage(key, imageUrl.searchParams.get("gender") === "M" ? "M"
                : imageUrl.searchParams.get("gender") === "F" ? "F" : undefined,
            imageUrl.searchParams.get("appearance") === "pregnant");
            expect(image).toBeDefined();
            expect(statSync(image!.path).isFile()).toBe(true);
            return image!.path;
        });
        expect(new Set(paths).size).toBe(paths.length);
        expect(body.artwork).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: "Cloverhop", imageUrl: expect.stringMatching(versionedPicture("/api/companions/thumbnail/cloverhop?size=288")) }),
        ]));
        const keys = body.artwork.map(art => new URL(art.imageUrl, url).pathname);
        expect(new Set(keys).size).toBe(keys.length);
        expect(body.artwork.some(art => art.imageUrl.includes("gender="))).toBe(false);
        expect(body.artwork.some(art => art.imageUrl.includes("appearance="))).toBe(false);
    });

    test("reports unconfigured roles without looking up a Discord profile", async () => {
        vi.stubEnv("DEVELOPER_ID", "");
        vi.stubEnv("ARTIST_ID", " ");
        const body = await (await fetch(url)).json();
        expect(body.people).toEqual([
            { role: "Developer", configured: false, profile: null, profileUrl: null },
            { role: "Artist", configured: false, profile: null, profileUrl: null },
        ]);
        expect(profiles.get).not.toHaveBeenCalled();
    });

    test("reports unexpected lookup failures", async () => {
        profiles.get.mockRejectedValue(new Error("offline"));
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        const response = await fetch(url);
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: "Could not load credits." });
        expect(log).toHaveBeenCalled();
        log.mockRestore();
    });
});
