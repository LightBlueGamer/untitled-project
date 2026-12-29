import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import type { Server } from "node:http";

vi.mock("../src/core/database.js", () => ({
    getPool: () => ({ query: vi.fn(async () => ({ rows: [] })) }),
    getCache: () => {
        const multi = { incr: () => multi, expire: () => multi, exec: async () => [1, 1] };
        return { get: vi.fn(async () => null), expire: vi.fn(async () => 0), multi: () => multi };
    },
}));

const { default: app } = await import("../src/app.js");

let server: Server;
let base: string;

beforeAll(async () => {
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Server did not bind to a port");
    base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

const get = (path: string) => fetch(`${base}${path}`, { redirect: "manual" });

describe("page routes", () => {
    test.each([
        "/casino", "/battle", "/skills", "/companions", "/credits",
        "/items", "/item", "/companion", "/family", "/wiki", "/store",
    ])("%s.html permanently redirects to the clean path and keeps the query string", async path => {
        const response = await get(`${path}.html?id=7&tab=a`);
        expect(response.status).toBe(301);
        expect(response.headers.get("location")).toBe(`${path}?id=7&tab=a`);
    });

    test.each([
        ["/compendium", "companions.html"], ["/companions", "companions.html"], ["/credits", "credits.html"],
        ["/items", "items.html"], ["/item", "item.html"], ["/companion", "companion.html"],
        ["/family", "family.html"], ["/wiki", "wiki.html"], ["/store", "store.html"], ["/auction", "auction.html"],
    ])("%s serves public/%s without login", async path => {
        const response = await get(path);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toMatch(/text\/html/);
        expect(await response.text()).toContain("site-update.js");
    });

    test.each(["/casino", "/battle", "/skills", "/trade", "/notifications", "/notifications.html"])(
        "%s requires login", async path => {
            const response = await get(path);
            expect(response.status).toBe(302);
            expect(response.headers.get("location")).toBe("/");
        },
    );

    test("skills profiles are public when a player is given", async () => {
        const response = await get("/skills?player=someone");
        expect(response.status).toBe(200);
        expect(await response.text()).toContain("site-update.js");
    });

    test("pages without a legacy redirect are not redirected", async () => {
        for (const path of ["/auction.html", "/trade.html"]) {
            const response = await get(path);
            expect(response.status, path).not.toBe(301);
        }
    });

    test("pages, scripts and API replies carry the security headers", async () => {
        vi.stubEnv("NODE_ENV", "production");
        try {
            for (const path of ["/items", "/scripts/nav.js", "/api/site-version", "/casino"]) {
                const { headers } = await get(path);
                const policy = headers.get("content-security-policy");
                expect(policy, path).toContain("default-src 'self'");
                expect(policy, path).toContain("img-src 'self' blob: https://cdn.discordapp.com");
                expect(policy, path).toContain("frame-ancestors 'self'");
                expect(policy, path).not.toContain("script-src");
                expect(headers.get("x-content-type-options"), path).toBe("nosniff");
                expect(headers.get("x-frame-options"), path).toBe("SAMEORIGIN");
                expect(headers.get("strict-transport-security"), path).toBe("max-age=2592000");
                expect(headers.get("x-powered-by"), path).toBeNull();
            }
        } finally {
            vi.unstubAllEnvs();
        }
        expect((await get("/items")).headers.get("strict-transport-security")).toBeNull();
    });

    test("the version check answers for the page that asks", async () => {
        const html = await (await get("/items")).text();
        const [, version, page] = html.match(/data-website-version="([a-f0-9]{64})" data-website-page="([^"]+)"/)!;
        expect(page).toBe("public/items.html");
        const check = async (query: string) => (await (await get(`/api/site-version${query}`)).json() as { version: string }).version;
        expect(await check(`?page=${encodeURIComponent(page)}`)).toBe(version);
        expect(await check("")).not.toBe(version);
        expect(await check("?page=a&page=b")).toBe(await check(""));
    });

    test("every page has a head tag for the shared scripts", () => {
        for (const directory of ["public", "private"]) {
            for (const name of readdirSync(directory).filter(file => file.endsWith(".html"))) {
                expect(readFileSync(`${directory}/${name}`, "utf8"), name).toContain("<head>");
            }
        }
    });
});
