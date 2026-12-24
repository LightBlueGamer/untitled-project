import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const cache = vi.hoisted(() => ({ get: vi.fn(), getDel: vi.fn(), set: vi.fn(), expire: vi.fn() }));
const database = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn() }));
vi.mock("../src/core/database.js", () => ({ getCache: () => cache, getPool: () => database }));

import { authApiRouter, authRouter, discordOAuthCallback, refreshSession } from "../src/web/auth.js";
import adminRouter from "../src/api/admin.js";

const realFetch = globalThis.fetch;
const cookie = `ledger_session=${"a".repeat(43)}`;
let server: Server;
let base: string;

beforeAll(async () => {
    const app = express();
    app.use(refreshSession);
    app.use("/auth", authRouter);
    app.use("/api/auth", authApiRouter);
    app.use("/api/admin", adminRouter);
    app.get("/callback", discordOAuthCallback);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

beforeEach(() => {
    vi.stubEnv("DISCORD_CLIENT_ID", "client");
    vi.stubEnv("DISCORD_CLIENT_SECRET", "secret");
    vi.stubEnv("DISCORD_REDIRECT_URI", "http://localhost/callback");
    vi.stubEnv("DISCORD_TOKEN", "bot-token");
    cache.get.mockReset().mockResolvedValue(null);
    cache.getDel.mockReset().mockResolvedValue("1");
    cache.set.mockReset().mockResolvedValue("OK");
    cache.expire.mockReset().mockResolvedValue(true);
    database.query.mockReset().mockResolvedValue({ rows: [] });
    database.connect.mockReset();
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

function login(token?: string) {
    cache.get.mockResolvedValue(JSON.stringify({ id: "1", username: "test", displayName: "Test", discordAccessToken: token }));
}

describe("server admin", () => {
    test("extends an active login when the session is used", async () => {
        login();
        const response = await realFetch(`${base}/api/auth/me`, { headers: { cookie } });

        expect(cache.expire).toHaveBeenCalledWith(
            `login-session:${"a".repeat(43)}`,
            7 * 24 * 60 * 60,
        );
        expect(response.headers.get("set-cookie")).toContain("Max-Age=604800");
        expect((await response.json()).user).toEqual({ id: "1", username: "test", displayName: "Test" });
    });

    test.each([["production", true], ["development", false]])("sets HTTPS-only login cookies in %s: %s", async (environment, secure) => {
        vi.stubEnv("NODE_ENV", environment);
        login();
        const active = await realFetch(`${base}/api/auth/me`, { headers: { cookie } });
        const logout = await realFetch(`${base}/auth/logout`, { method: "POST", redirect: "manual" });
        for (const response of [active, logout]) {
            const value = response.headers.get("set-cookie")!;
            expect(value).toContain("HttpOnly; SameSite=Lax");
            expect(value.split("; ").includes("Secure")).toBe(secure);
        }
    });

    test("requests guild access and keeps the token out of the public session", async () => {
        const start = await realFetch(`${base}/auth/discord`, { redirect: "manual" });
        const authorization = new URL(start.headers.get("location")!);
        expect(authorization.searchParams.get("scope")).toBe("identify guilds");
        vi.stubGlobal("fetch", vi.fn()
            .mockResolvedValueOnce(Response.json({ access_token: "user-token", token_type: "Bearer" }))
            .mockResolvedValueOnce(Response.json({ id: "1", username: "test" })));
        const callback = await realFetch(`${base}/callback?code=code&state=${"a".repeat(64)}`, { redirect: "manual" });
        expect(callback.status).toBe(302);
        const sessionCall = cache.set.mock.calls.find(call => call[0].startsWith("login-session:"));
        expect(JSON.parse(sessionCall![1]).discordAccessToken).toBe("user-token");
        login("user-token");
        const me = await realFetch(`${base}/api/auth/me`, { headers: { cookie } });
        expect((await me.json()).user).toEqual({ id: "1", username: "test", displayName: "Test" });
    });

    test("requires login and reconnects old or revoked sessions", async () => {
        expect((await realFetch(`${base}/api/admin/guilds`)).status).toBe(401);
        login();
        let response = await realFetch(`${base}/api/admin/guilds`, { headers: { cookie } });
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ reconnect: true });
        login("expired");
        vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 401 })));
        response = await realFetch(`${base}/api/admin/guilds`, { headers: { cookie } });
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ reconnect: true });
    });

    test("returns all manageable servers, including those without the bot", async () => {
        login("user-token");
        vi.stubEnv("DISCORD_TOKEN", "");
        const discordFetch = vi.fn(async () => Response.json([
                    { id: "1", name: "Manager", permissions: "32", icon: "a".repeat(32) },
                    { id: "2", name: "Administrator", permissions: "8", icon: `a_${"b".repeat(32)}` },
                    { id: "3", name: "Owner", permissions: "0", owner: true },
                    { id: "4", name: "No permission", permissions: "16" },
                    { id: "5", name: "No bot", permissions: "32" },
        ]));
        vi.stubGlobal("fetch", discordFetch);
        const response = await realFetch(`${base}/api/admin/guilds`, { headers: { cookie } });
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.json()).toEqual({ servers: [
            { id: "1", name: "Manager", iconUrl: `https://cdn.discordapp.com/icons/1/${"a".repeat(32)}.png?size=128` },
            { id: "2", name: "Administrator", iconUrl: `https://cdn.discordapp.com/icons/2/a_${"b".repeat(32)}.gif?size=128` },
            { id: "3", name: "Owner", iconUrl: null },
            { id: "5", name: "No bot", iconUrl: null },
        ] });
        expect(discordFetch).toHaveBeenCalledOnce();
        expect(discordFetch.mock.calls[0][1].headers.Authorization).toBe("Bearer user-token");
    });

    test("paginates user guilds and surfaces Discord failures", async () => {
        login("user-token");
        const discordFetch = vi.fn(async (url) => {
            if (url.searchParams.has("after")) return Response.json([{ id: "201", name: "Last", permissions: "32" }]);
            return Response.json(Array.from({ length: 200 }, (_, index) => ({ id: String(index + 1), name: "Guild", permissions: "0" })));
        });
        vi.stubGlobal("fetch", discordFetch);
        let response = await realFetch(`${base}/api/admin/guilds`, { headers: { cookie } });
        expect(await response.json()).toEqual({ servers: [{ id: "201", name: "Last", iconUrl: null }] });
        expect(discordFetch).toHaveBeenCalledTimes(2);
        vi.spyOn(console, "error").mockImplementation(() => {});
        discordFetch.mockRejectedValue(new Error("offline"));
        response = await realFetch(`${base}/api/admin/guilds`, { headers: { cookie } });
        expect(response.status).toBe(502);
        expect(await response.json()).toHaveProperty("error");
    });

    test("checks current access on a server's admin page", async () => {
        expect((await realFetch(`${base}/api/admin/guilds/1`)).status).toBe(401);
        login("user-token");
        let permission = "32";
        const discordFetch = vi.fn(async (_url, init) => Response.json(
            init.headers.Authorization.startsWith("Bearer")
                ? [{ id: "1", name: "Server", permissions: permission }]
                : [{ id: "1" }],
        ));
        vi.stubGlobal("fetch", discordFetch);
        let response = await realFetch(`${base}/api/admin/guilds/1`, { headers: { cookie } });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ server: { id: "1", name: "Server", iconUrl: null }, botInstalled: true, inviteUrl: null });
        discordFetch.mockClear();
        permission = "0";
        response = await realFetch(`${base}/api/admin/guilds/1`, { headers: { cookie } });
        expect(response.status).toBe(404);
        expect(discordFetch).toHaveBeenCalledOnce();
        expect((await realFetch(`${base}/api/admin/guilds/not-an-id`, { headers: { cookie } })).status).toBe(404);
    });

    test("offers an invite for an authorized server without the bot", async () => {
        login("user-token");
        let botPresent = false;
        const discordFetch = vi.fn(async (url, init) => {
            if (init.headers.Authorization.startsWith("Bearer")) {
                return Response.json([{ id: "201", name: "Server", permissions: "32" }]);
            }
            if (url.searchParams.has("after")) return Response.json(botPresent ? [{ id: "201" }] : []);
            return Response.json(Array.from({ length: 200 }, (_, index) => ({ id: String(index + 1) })));
        });
        vi.stubGlobal("fetch", discordFetch);
        const response = await realFetch(`${base}/api/admin/guilds/201`, { headers: { cookie } });
        const data = await response.json();
        expect(response.status).toBe(200);
        expect(data.botInstalled).toBe(false);
        const invite = new URL(data.inviteUrl);
        expect(invite.origin + invite.pathname).toBe("https://discord.com/oauth2/authorize");
        expect(Object.fromEntries(invite.searchParams)).toEqual({
            client_id: "client", scope: "bot applications.commands", permissions: "268520448",
            guild_id: "201", disable_guild_select: "true",
        });
        expect(discordFetch).toHaveBeenCalledTimes(3);
        botPresent = true;
        const installed = await realFetch(`${base}/api/admin/guilds/201`, { headers: { cookie } });
        expect(await installed.json()).toMatchObject({ botInstalled: true, inviteUrl: null });
    });

    test("reports bot membership errors instead of showing an invite or asking to reconnect", async () => {
        login("user-token");
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.stubGlobal("fetch", vi.fn(async (_url, init) =>
            init.headers.Authorization.startsWith("Bearer")
                ? Response.json([{ id: "1", name: "Server", permissions: "32" }])
                : new Response("", { status: 401 })));
        let response = await realFetch(`${base}/api/admin/guilds/1`, { headers: { cookie } });
        expect(response.status).toBe(502);
        expect(await response.json()).not.toHaveProperty("reconnect");
        vi.stubEnv("DISCORD_TOKEN", "");
        response = await realFetch(`${base}/api/admin/guilds/1`, { headers: { cookie } });
        expect(response.status).toBe(503);
        expect(await response.json()).toHaveProperty("error");
        vi.stubEnv("DISCORD_TOKEN", "bot-token");
        vi.stubEnv("DISCORD_CLIENT_ID", "");
        vi.stubGlobal("fetch", vi.fn(async (_url, init) => Response.json(
            init.headers.Authorization.startsWith("Bearer") ? [{ id: "1", name: "Server", permissions: "32" }] : [],
        )));
        response = await realFetch(`${base}/api/admin/guilds/1`, { headers: { cookie } });
        expect(response.status).toBe(503);
    });

    test("restricts settings to current server managers and validates channels and formulas", async () => {
        const path = `${base}/api/admin/guilds/1/settings`;
        const body = { enabled: true, channelId: "9", levelFormula: "level * 100", messageFormula: "baseXp * 2" };
        const headers = { cookie, "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" };
        expect((await realFetch(path)).status).toBe(401);
        login("user-token");
        let permission = "0";
        const discordFetch = vi.fn(async (url, init) => {
            if (init.headers.Authorization.startsWith("Bearer")) return Response.json([{ id: "1", name: "Server", permissions: permission }]);
            if (String(url).endsWith("/members/1")) return Response.json({ roles: ["11"] });
            return Response.json([
                { id: "9", name: "general", type: 0, permission_overwrites: [] },
                { id: "8", name: "voice", type: 2 },
                { id: "7", name: "private", type: 0, permission_overwrites: [{ id: "1", type: 0, deny: "1024", allow: "0" }] },
                { id: "6", name: "role-access", type: 0, permission_overwrites: [
                    { id: "1", type: 0, deny: "1024", allow: "0" }, { id: "11", type: 0, deny: "0", allow: "1024" },
                ] },
                { id: "5", name: "member-denied", type: 0, permission_overwrites: [
                    { id: "11", type: 0, deny: "0", allow: "1024" }, { id: "1", type: 1, deny: "1024", allow: "0" },
                ] },
            ]);
        });
        vi.stubGlobal("fetch", discordFetch);
        expect((await realFetch(path, { headers: { cookie } })).status).toBe(404);
        expect((await realFetch(path, { method: "POST", headers, body: JSON.stringify(body) })).status).toBe(404);
        expect(database.query).not.toHaveBeenCalled();
        permission = "1056";
        const settings = await realFetch(path, { headers: { cookie } });
        expect(settings.status).toBe(200);
        expect(await settings.json()).toMatchObject({ settings: { enabled: false, channelId: null }, channels: [
            { id: "9", name: "general" }, { id: "6", name: "role-access" },
        ], defaultFormulas: { levelFormula: "default", messageFormula: "baseXp" } });
        const post = (values: object, requestHeaders = headers) => realFetch(path, { method: "POST", headers: requestHeaders, body: JSON.stringify(values) });
        expect((await post(body, { ...headers, "X-Requested-With": "" })).status).toBe(400);
        expect((await post({ ...body, channelId: "8" })).status).toBe(400);
        expect((await post({ ...body, channelId: "7" })).status).toBe(400);
        expect((await post({ ...body, levelFormula: "level / 0" })).status).toBe(400);
        expect((await post({ ...body, messageFormula: "process.exit()" })).status).toBe(400);
        expect((await post({ ...body, messageFormula: "floor(baseXp)" })).status).toBe(400);
        expect((await post({ ...body, levelFormula: "random(10, 20)" })).status).toBe(400);
        expect((await post({ ...body, messageFormula: "random(10, 20)" })).status).toBe(200);
        expect((await post(body)).status).toBe(200);
        expect(database.query).toHaveBeenLastCalledWith(expect.stringContaining("INSERT INTO guild_level_settings"),
            ["1", true, "9", "level * 100", "baseXp * 2"]);
        expect((await post({ ...body, channelId: null, enabled: false })).status).toBe(200);
        database.query.mockResolvedValue({ rows: [{
            enabled: true, channel_id: null, level_formula: "level * 100", message_formula: "floor(baseXp / 2)",
        }] });
        expect((await post({ ...body, messageFormula: "floor(baseXp / 2)" })).status).toBe(200);
        expect((await post({ ...body, messageFormula: "floor(baseXp / 3)" })).status).toBe(400);
    });

    test("restricts rewards and member edits to manageable roles and members", async () => {
        login("user-token");
        let permission = "32";
        const role = (id: string, position: number, permissions = "0", managed = false) => ({ id, name: `role-${id}`, position, permissions, managed });
        vi.stubGlobal("fetch", vi.fn(async (url, init) => {
            const path = String(url);
            if (init.headers.Authorization.startsWith("Bearer")) return Response.json([{ id: "1", name: "Server", permissions: permission }]);
            if (path.endsWith("/roles")) return Response.json([role("1", 0), role("10", 5), role("11", 6, "268435456"), role("12", 2), role("13", 7), role("14", 1, "0", true)]);
            if (path.endsWith("/users/@me")) return Response.json({ id: "2" });
            if (path.endsWith("/guilds/1")) return Response.json({ owner_id: "99" });
            if (path.endsWith("/members/1")) return Response.json({ roles: ["10"] });
            if (path.endsWith("/members/2")) return Response.json({ roles: ["11"] });
            if (path.endsWith("/members/3")) return Response.json({ roles: ["13"] });
            if (path.endsWith("/members/4")) return Response.json({ roles: [] });
            return new Response("", { status: 404 });
        }));
        const path = `${base}/api/admin/guilds/1`;
        const headers = { cookie, "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" };
        const post = (url: string, body: object) => realFetch(`${path}${url}`, { method: "POST", headers, body: JSON.stringify(body) });
        const reward = { prestige: 1, level: 4, roleId: "12" };
        expect((await post("/rewards", reward)).status).toBe(403);
        permission = "268435488";
        const management = await realFetch(`${path}/management`, { headers: { cookie } });
        expect(await management.json()).toMatchObject({ canManage: true, botCanManage: true, roles: [{ id: "12", name: "role-12" }] });
        expect((await post("/rewards", { ...reward, roleId: "13" })).status).toBe(403);
        expect((await post("/rewards", { ...reward, level: 21 })).status).toBe(400);
        expect((await post("/rewards", { ...reward, prestige: null, level: null })).status).toBe(400);
        const query = vi.fn(async (sql: string) => sql.includes("RETURNING id") ? { rows: [{ id: "1" }] } : { rows: [] });
        database.connect.mockResolvedValue({ query, release: vi.fn() });
        expect((await post("/rewards", reward)).status).toBe(200);
        expect(query).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO guild_level_rewards"), ["1", 1, 4, "12"]);
        const player = { userId: "3", prestige: 0, level: 1, experience: 0 };
        expect((await post("/players/3", { before: player, after: player })).status).toBe(403);
        const lower = { ...player, userId: "4" };
        expect((await post("/players/4", { before: lower, after: { ...lower, level: 10 } })).status).toBe(400);
        query.mockImplementation(async (sql: string) => {
            if (sql.includes("FROM guild_level_players")) return { rows: [{ user_id: "4", level: 2, prestige: 0, experience: "0" }] };
            return { rows: [] };
        });
        expect((await post("/players/4", { before: lower, after: lower })).status).toBe(409);
    });
});
