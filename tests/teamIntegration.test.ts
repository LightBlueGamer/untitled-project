import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import pg from "pg";
import express from "express";
import type { Server } from "node:http";

const mocks = vi.hoisted(() => ({ pool: null as pg.Pool | null, user: { id: "owner" } as { id: string } | null }));
vi.mock("../src/core/database.js", () => ({
    getPool: () => {
        if (!mocks.pool) throw new Error("Test database is not initialized");
        return mocks.pool;
    },
    getCache: () => ({ del: async () => 1 }),
}));
vi.mock("../src/web/auth.js", () => ({ loadSession: async () => mocks.user }));

import accountDeletionSql from "../src/migrations/0007_account_deletion.js";
import { initializeCompanionStorage, loseCompanion, obtainCompanion } from "../src/game/companions/companionStorage.js";
import { initializeItemStorage } from "../src/game/items/itemStorage.js";
import { createAuction, initializeAuctionStorage } from "../src/game/economy/auctionStorage.js";
import { changeCompanionTeam, getCompanionTeam, getIndividualCompanionTeam } from "../src/game/companions/teamStorage.js";
import { companionPotentialStats, getCompanion } from "../src/resources/companions.js";
import teamRouter from "../src/api/routes/teams.js";
import { createCompanionInstance, initializeCompanionInstances } from "../src/game/companions/companionInstances.js";
import { initializeAssetHighlights } from "../src/game/players/assetHighlights.js";
import { versionedPicture } from "./pictureUrl.js";

const databaseUrl = process.env.TEST_POSTGRES_URL;
const integration = databaseUrl ? describe : describe.skip;

integration("companion teams with PostgreSQL", () => {
    const schema = `test_teams_${process.pid}_${Date.now()}`;
    let admin: pg.Pool;
    let server: Server;
    let url: string;

    beforeAll(async () => {
        admin = new pg.Pool({ connectionString: databaseUrl });
        await admin.query(`CREATE SCHEMA ${schema}`);
        mocks.pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
        await mocks.pool.query("CREATE TABLE players (id TEXT PRIMARY KEY, data JSONB NOT NULL)");
        await initializeAssetHighlights();
        await initializeCompanionStorage();
        await initializeItemStorage();
        await initializeAuctionStorage();
        await initializeCompanionInstances();
        await mocks.pool.query(accountDeletionSql);
        await mocks.pool.query(`INSERT INTO players (id, data) VALUES
            ('owner', '{"name":"Owner","balance":1000}'), ('copies', '{"name":"Copies","balance":1000}'),
            ('full', '{"name":"Full","balance":1000}')`);
        const app = express();
        app.use("/api/teams", teamRouter);
        server = app.listen(0);
        await new Promise<void>(resolve => server.once("listening", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing test server address");
        url = `http://127.0.0.1:${address.port}/api/teams`;
    });

    afterAll(async () => {
        if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        await mocks.pool?.end();
        if (admin) {
            await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
            await admin.end();
        }
    });

    test("API authenticates mutations, allows duplicates and variants, and exposes teams publicly", async () => {
        const post = (body: object, headers = { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" }) =>
            fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
        await obtainCompanion("owner", "mossprout");
        await obtainCompanion("owner", "mossprout");
        await obtainCompanion("owner", "mossprout~gold");
        mocks.user = null;
        expect((await post({ action: "add", key: "mossprout" })).status).toBe(401);
        expect((await fetch(`${url}/owner`)).status).toBe(200);
        expect((await fetch(`${url}/missing`)).status).toBe(404);
        mocks.user = { id: "owner" };
        expect((await post({ action: "add", key: "mossprout" }, { "Content-Type": "application/json", "X-Requested-With": "" })).status).toBe(400);
        expect((await post({ action: "add", key: "invalid" })).status).toBe(409);
        expect((await post({ action: "remove", key: "mossprout", slot: 1.5 })).status).toBe(400);
        expect((await post({ action: "add", key: "mossprout", playerId: "copies" })).status).toBe(200);
        expect((await post({ action: "add", key: "mossprout" })).status).toBe(200);
        expect((await post({ action: "add", key: "mossprout" })).status).toBe(409);
        expect((await post({ action: "add", key: "mossprout~gold" })).status).toBe(200);
        const response = await fetch(`${url}/owner`);
        expect(response.headers.get("cache-control")).toBe("no-store");
        const team = await response.json();
        expect(team).toMatchObject({ capacity: 5, members: [
            { slot: 1, key: "mossprout", name: "Mossprout" },
            { slot: 2, key: "mossprout", name: "Mossprout" },
            { slot: 3, key: "mossprout~gold", name: "Gold Mossprout" },
        ] });
        for (const member of team.members.slice(0, 2)) {
            expect(member.imageUrl).toContain("/api/companions/image/mossprout");
            expect(member.thumbnailUrl).toMatch(versionedPicture(member.gender === "M"
                ? "/api/companions/thumbnail/mossprout?gender=M&size=288"
                : "/api/companions/thumbnail/mossprout?size=288"));
        }
        expect(team.members[2].imageUrl).toContain("mossprout~gold");
        expect(team.members[2]).not.toHaveProperty("thumbnailUrl");
        const gold = (await getIndividualCompanionTeam("owner"))[2];
        expect((await (await fetch(`${url}/owner`)).json()).members[2].stats)
            .toEqual(companionPotentialStats(getCompanion(gold.key)!.stats, gold.potential));
        expect(await getCompanionTeam("copies")).toEqual([]);
        expect((await post({ action: "remove", key: "mossprout~gold", slot: 2 })).status).toBe(409);
        expect((await post({ action: "remove", key: "mossprout", slot: 2 })).status).toBe(200);
        expect(await getCompanionTeam("owner")).toEqual(["mossprout", "mossprout~gold"]);
        await mocks.pool!.query("INSERT INTO player_companions (player_id, companion_key, quantity) VALUES ('owner', 'retired_companion', 1)");
        const client = await mocks.pool!.connect();
        try {
            await createCompanionInstance(client, "retired_companion", { playerId: "owner" });
        } finally {
            client.release();
        }
        expect((await post({ action: "add", key: "retired_companion" })).status).toBe(200);
        expect(await (await fetch(`${url}/owner`)).json()).toMatchObject({
            members: [{}, {}, { key: "retired_companion", name: null, stats: null }],
        });
    });

    test("serializes concurrent additions against both available copies and the five-slot limit", async () => {
        await obtainCompanion("copies", "coinling");
        await obtainCompanion("copies", "coinling");
        const additions = await Promise.all(Array.from({ length: 10 }, () => changeCompanionTeam("copies", { action: "add", key: "coinling" })));
        expect(additions.filter(result => result === "added")).toHaveLength(2);
        expect(await getCompanionTeam("copies")).toEqual(["coinling", "coinling"]);
        for (let i = 0; i < 10; i++) await obtainCompanion("full", "sparkit");
        const full = await Promise.all(Array.from({ length: 10 }, () => changeCompanionTeam("full", { action: "add", key: "sparkit" })));
        expect(full.filter(result => result === "added")).toHaveLength(5);
        expect(full.filter(result => result === "full")).toHaveLength(5);
    });

    test("API adds the requested individual copy to a team", async () => {
        await mocks.pool!.query(`INSERT INTO players (id,data) VALUES ('selector','{"name":"Selector"}')`);
        await obtainCompanion("selector", "sparkit");
        await obtainCompanion("selector", "sparkit");
        const copies = await mocks.pool!.query<{ id: string }>(
            "SELECT id::text FROM companion_instances WHERE player_id='selector' ORDER BY id",
        );
        mocks.user = { id: "selector" };
        try {
            const response = await fetch(url, {
                method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
                body: JSON.stringify({ action: "add", key: "sparkit", instanceId: copies.rows[1].id }),
            });
            expect(response.status).toBe(200);
            const team = await mocks.pool!.query<{ id: string }>(
                "SELECT instance_id::text AS id FROM companion_team_instances WHERE player_id='selector'",
            );
            expect(team.rows).toEqual([{ id: copies.rows[1].id }]);
        } finally {
            mocks.user = { id: "owner" };
        }
    });

    test("prevents losing or listing copies needed by the team and allows excess copies to be traded", async () => {
        const listing = { kind: "companion" as const, key: "coinling", quantity: 1, title: "Coinling", description: "", price: 100, hours: 2 };
        await expect(loseCompanion("copies", "coinling")).rejects.toThrow("team");
        await expect(createAuction("copies", listing)).rejects.toThrow("team");
        expect((await mocks.pool!.query("SELECT data->>'balance' AS balance FROM players WHERE id = 'copies'")).rows[0].balance).toBe("1000");
        expect(await changeCompanionTeam("copies", { action: "remove", slot: 1, expectedKey: "coinling" })).toBe("removed");
        await createAuction("copies", listing);
        expect(await getCompanionTeam("copies")).toEqual(["coinling"]);
        await expect(loseCompanion("copies", "coinling")).rejects.toThrow("team");
    });

    test("an auction and team addition cannot both take the same last copy", async () => {
        for (let i = 0; i < 6; i++) {
            const id = `racer-${i}`;
            await mocks.pool!.query("INSERT INTO players (id, data) VALUES ($1, '{\"name\":\"Racer\",\"balance\":1000}')", [id]);
            await obtainCompanion(id, "sparkit");
            const [team, auction] = await Promise.allSettled([
                changeCompanionTeam(id, { action: "add", key: "sparkit" }),
                createAuction(id, { kind: "companion", key: "sparkit", quantity: 1, title: "Sparkit", description: "", price: 100, hours: 2 }),
            ]);
            expect(team.status).toBe("fulfilled");
            if (team.status !== "fulfilled") throw team.reason;
            if (team.value === "added") expect(auction.status).toBe("rejected");
            else {
                expect(team.value).toBe("unowned");
                expect(auction.status).toBe("fulfilled");
            }
            const owned = await mocks.pool!.query<{ quantity: number }>("SELECT quantity FROM player_companions WHERE player_id = $1 AND companion_key = 'sparkit'", [id]);
            expect((await getCompanionTeam(id)).length).toBeLessThanOrEqual(owned.rows[0]?.quantity ?? 0);
        }
    });
});
