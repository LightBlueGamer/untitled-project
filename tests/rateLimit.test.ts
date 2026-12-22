import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const redis = vi.hoisted(() => ({ counts: new Map<string, number>(), down: false }));
vi.mock("../src/core/database.js", () => ({
    getCache: () => {
        if (redis.down) throw new Error("Redis is not initialized");
        return {
            multi: () => {
                const ops: (() => number)[] = [];
                const chain = {
                    incr: (key: string) => {
                        ops.push(() => { const next = (redis.counts.get(key) ?? 0) + 1; redis.counts.set(key, next); return next; });
                        return chain;
                    },
                    expire: () => { ops.push(() => 1); return chain; },
                    exec: async () => ops.map(op => op()),
                };
                return chain;
            },
        };
    },
}));

import { clientIp, rateLimit } from "../src/web/rateLimit.js";

let server: Server;
let base: string;

beforeAll(async () => {
    const app = express();
    // Stand-in for refreshSession: the test names the logged-in user with a header.
    app.use((request, response, next) => {
        const user = request.get("x-test-user");
        if (user) response.locals.sessionUserId = user;
        next();
    });
    app.use("/writes", rateLimit({ name: "writes", limit: 3, windowSeconds: 10, by: "user", methods: "writes" }));
    app.use("/reads", rateLimit({ name: "reads", limit: 2, windowSeconds: 10, by: "user", methods: "reads" }));
    app.use("/ip", rateLimit({ name: "ip", limit: 2, windowSeconds: 60, by: "ip", methods: "all" }));
    app.all(/.*/, (_request, response) => { response.json({ ok: true }); });
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });
beforeEach(() => {
    redis.counts.clear();
    redis.down = false;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-23T12:00:01Z"));
});
afterEach(() => { vi.useRealTimers(); });

const call = (path: string, method = "POST", headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { method, headers });

describe("rate limiting", () => {
    test("allows requests up to the limit, then answers 429 with Retry-After", async () => {
        for (let i = 0; i < 3; i++) expect((await call("/writes", "POST", { "x-test-user": "a" })).status).toBe(200);
        const blocked = await call("/writes", "POST", { "x-test-user": "a" });
        expect(blocked.status).toBe(429);
        expect(blocked.headers.get("retry-after")).toBe("9");
        expect(await blocked.json()).toEqual({ error: expect.stringContaining("Too many requests") });
    });

    test("each user has their own budget", async () => {
        for (let i = 0; i < 3; i++) await call("/writes", "POST", { "x-test-user": "a" });
        expect((await call("/writes", "POST", { "x-test-user": "a" })).status).toBe(429);
        expect((await call("/writes", "POST", { "x-test-user": "b" })).status).toBe(200);
    });

    test("the budget resets in the next window", async () => {
        for (let i = 0; i < 3; i++) await call("/writes", "POST", { "x-test-user": "a" });
        expect((await call("/writes", "POST", { "x-test-user": "a" })).status).toBe(429);
        vi.setSystemTime(new Date("2026-12-23T12:00:10Z"));
        expect((await call("/writes", "POST", { "x-test-user": "a" })).status).toBe(200);
    });

    test("action limits ignore reads, and read limits ignore actions", async () => {
        for (let i = 0; i < 5; i++) expect((await call("/writes", "GET", { "x-test-user": "a" })).status).toBe(200);
        for (let i = 0; i < 5; i++) expect((await call("/reads", "POST", { "x-test-user": "a" })).status).toBe(200);
        await call("/reads", "GET", { "x-test-user": "a" });
        await call("/reads", "GET", { "x-test-user": "a" });
        expect((await call("/reads", "GET", { "x-test-user": "a" })).status).toBe(429);
    });

    test("visitors without a session are counted by their Cloudflare client IP", async () => {
        const one = { "cf-connecting-ip": "203.0.113.1" };
        await call("/writes", "POST", one);
        await call("/writes", "POST", one);
        await call("/writes", "POST", one);
        expect((await call("/writes", "POST", one)).status).toBe(429);
        expect((await call("/writes", "POST", { "cf-connecting-ip": "203.0.113.2" })).status).toBe(200);
    });

    test("IP rules count per IP even for logged-in users", async () => {
        const headers = { "cf-connecting-ip": "198.51.100.7" };
        await call("/ip", "GET", { ...headers, "x-test-user": "a" });
        await call("/ip", "GET", { ...headers, "x-test-user": "b" });
        expect((await call("/ip", "GET", { ...headers, "x-test-user": "c" })).status).toBe(429);
    });

    test("requests are allowed when Redis is unavailable", async () => {
        redis.down = true;
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        for (let i = 0; i < 5; i++) expect((await call("/writes", "POST", { "x-test-user": "a" })).status).toBe(200);
        error.mockRestore();
    });
});

describe("clientIp", () => {
    const request = (remoteAddress: string, header?: string) => ({
        socket: { remoteAddress },
        get: (name: string) => (name.toLowerCase() === "cf-connecting-ip" ? header : undefined),
    }) as unknown as Parameters<typeof clientIp>[0];

    test("trusts CF-Connecting-IP only from local or private connections", () => {
        expect(clientIp(request("127.0.0.1", "203.0.113.9"))).toBe("203.0.113.9");
        expect(clientIp(request("::ffff:172.18.0.1", "203.0.113.9"))).toBe("203.0.113.9");
        expect(clientIp(request("::1", "2001:db8::1"))).toBe("2001:db8::1");
        expect(clientIp(request("198.51.100.20", "203.0.113.9"))).toBe("198.51.100.20");
    });

    test("ignores a malformed header", () => {
        expect(clientIp(request("127.0.0.1", "not-an-ip"))).toBe("127.0.0.1");
    });
});
