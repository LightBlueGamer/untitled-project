import { afterAll, beforeAll, describe, expect, test } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { profilePages } from "../src/web/profilePages.js";

describe("profile and leaderboard pages", () => {
    let server: Server;
    let url: string;
    beforeAll(async () => {
        const app = express();
        app.use(profilePages(process.cwd()));
        server = app.listen(0);
        await new Promise<void>(resolve => server.once("listening", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing test server address");
        url = `http://127.0.0.1:${address.port}`;
    });
    afterAll(async () => {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    });

    test("serves distinct leaderboard and profile pages", async () => {
        const leaderboard = await (await fetch(`${url}/leaderboard`)).text();
        const profile = await (await fetch(`${url}/profile?id=123`)).text();
        expect(leaderboard).toContain('id="listView"');
        expect(leaderboard).not.toContain('id="profileView"');
        expect(profile).toContain('id="profileView"');
        expect(profile).not.toContain('id="listView"');
        expect(profile).toContain('href="/leaderboard?find=me"');
    });

    test.each([
        ["/leaderboard?id=123&foo=bar", "/profile?id=123&foo=bar", 302],
        ["/leaderboard?view=profile", "/profile?view=profile", 302],
        ["/leaderboard.html?id=123", "/leaderboard?id=123", 301],
        ["/profile.html?id=123", "/profile?id=123", 301],
    ])("redirects %s without losing query parameters", async (path, target, status) => {
        const result = await fetch(url + path, { redirect: "manual" });
        expect(result.status).toBe(status);
        expect(result.headers.get("location")).toBe(target);
    });
});
