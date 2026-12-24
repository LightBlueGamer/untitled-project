import type { Server } from "node:http";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

const databaseUrl = process.env.TEST_POSTGRES_URL;
const web = vi.hoisted(() => ({ session: vi.fn(), discord: vi.fn() }));
vi.mock("../src/web/auth.js", () => ({ loadSession: web.session }));
vi.mock("../src/web/discordProfile.js", () => ({ getDiscordProfile: web.discord }));

describe.skipIf(!databaseUrl)("anonymous mode on PostgreSQL", () => {
    let db: typeof import("../src/core/database.js");
    let Player: typeof import("../src/classes/Player.js").default;
    let anonymousNames: typeof import("../src/web/anonymousPlayers.js").anonymousNames;
    let server: Server;
    let url: string;

    beforeAll(async () => {
        process.env.POSTGRES_URL = databaseUrl;
        process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:19865";
        db = await import("../src/core/database.js");
        ({ default: Player } = await import("../src/classes/Player.js"));
        ({ anonymousNames } = await import("../src/web/anonymousPlayers.js"));
        const { default: router } = await import("../src/api/routes/player.js");
        vi.spyOn(Player, "invalidate").mockResolvedValue();
        await db.initDatabase();
        const app = express();
        app.use("/api/players", router);
        server = app.listen(0);
        await new Promise<void>(resolve => server.once("listening", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing test server address");
        url = `http://127.0.0.1:${address.port}/api/players`;
    });

    afterAll(async () => {
        if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        if (db) await db.disconnect();
        vi.restoreAllMocks();
    });

    beforeEach(async () => {
        web.session.mockReset().mockResolvedValue({ id: "owner", username: "OwnerUser" });
        web.discord.mockReset().mockResolvedValue({ username: "owneruser", displayName: "Owner", avatarUrl: "/avatar" });
        await db.pool.query("DELETE FROM companion_battles");
        await db.pool.query("DELETE FROM players");
        await db.pool.query("INSERT INTO players (id,data) VALUES ('owner', '{\"name\":\"owneruser\",\"balance\":50}')");
    });

    const put = (path: string, body: unknown) => fetch(`${url}/me/${path}`, {
        method: "PUT", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" }, body: JSON.stringify(body),
    });
    const names = async () => (await (await fetch(url)).json() as { name: string }[]).map(player => player.name);

    test("shows Anonymous everywhere and restores the username when turned off", async () => {
        expect(await (await put("anonymous", { anonymous: true })).json()).toEqual({ anonymous: true, name: "Anonymous" });
        expect(await names()).toEqual(["Anonymous"]);
        const profile = await fetch(`${url}/owner`);
        const text = await profile.text();
        expect(JSON.parse(text)).toMatchObject({ name: "Anonymous", anonymous: true, discord: null, balance: 50 });
        expect(text.toLowerCase()).not.toContain("owneruser");
        expect(await anonymousNames(["owner", "other"])).toEqual(new Map([["owner", "Anonymous"]]));
        expect(await (await put("anonymous", { anonymous: false })).json()).toEqual({ anonymous: false, name: "owneruser" });
        expect((await (await fetch(`${url}/owner`)).json()).discord.username).toBe("owneruser");
        expect((await anonymousNames(["owner"])).size).toBe(0);
    });

    test("keeps a chosen display name and refuses the Discord username while anonymous", async () => {
        await put("name", { name: "Shadow" });
        expect(await (await put("anonymous", { anonymous: true })).json()).toEqual({ anonymous: true, name: "Shadow" });
        expect((await put("name", { name: "owneruser" })).status).toBe(400);
        expect((await put("name", { name: "Ghost" })).status).toBe(200);
        expect(await names()).toEqual(["Ghost"]);
        expect(await (await put("anonymous", { anonymous: false })).json()).toEqual({ anonymous: false, name: "Ghost" });
        expect((await put("name", { name: "owneruser" })).status).toBe(200);
    });

    test("is not undone or brought back by progress loaded before the change", async () => {
        const before = (await Player.findById("owner"))!;
        await put("anonymous", { anonymous: true });
        await before.addBalance(5).save();
        expect(await Player.findById("owner")).toMatchObject({ name: "Anonymous", anonymous: true, balance: 55 });
        const during = (await Player.findById("owner"))!;
        await put("anonymous", { anonymous: false });
        await during.addBalance(5).save();
        expect(await Player.findById("owner")).toMatchObject({ name: "owneruser", anonymous: false, balance: 60 });
    });

    test("renames the player in other players' saved practice battles", async () => {
        await db.pool.query("INSERT INTO players (id,data) VALUES ('rival', '{\"name\":\"Rival\"}')");
        await db.pool.query(
            `INSERT INTO companion_battles (player_id,id,revision,state)
             VALUES ('rival', gen_random_uuid(), 0, '{"opponent":{"id":"owner","name":"owneruser"}}')`,
        );
        await put("anonymous", { anonymous: true });
        const battle = await db.pool.query("SELECT state->'opponent'->>'name' AS name FROM companion_battles WHERE player_id='rival'");
        expect(battle.rows[0].name).toBe("Anonymous");
    });

    test("rejects invalid and signed-out requests", async () => {
        expect((await put("anonymous", { anonymous: "yes" })).status).toBe(400);
        web.session.mockResolvedValue(null);
        expect((await put("anonymous", { anonymous: true })).status).toBe(401);
        web.session.mockResolvedValue({ id: "missing", username: "missing" });
        expect((await put("anonymous", { anonymous: true })).status).toBe(404);
        expect(await names()).toEqual(["owneruser"]);
    });
});
