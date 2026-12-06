import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import pg from "pg";
import express from "express";
import type { Server } from "node:http";
import type { ButtonInteraction, ChatInputCommandInteraction } from "discord.js";

const mocks = vi.hoisted(() => ({ pool: null as pg.Pool | null }));
vi.mock("../src/core/database.js", () => ({
    getPool: () => {
        if (!mocks.pool) throw new Error("Battle test database is not initialized");
        return mocks.pool;
    },
}));
vi.mock("../src/web/auth.js", () => ({ loadSession: async () => ({ id: "pve" }) }));

import { initializeCompanionStorage } from "../src/game/companions/companionStorage.js";
import { initializeAuctionStorage } from "../src/game/economy/auctionStorage.js";
import { initializeCompanionInstances } from "../src/game/companions/companionInstances.js";
import {
    getBattle, getDiscordPracticeMessages, initializeCompanionBattles, startBattle,
    trackDiscordPracticeMessage, updateBattle,
} from "../src/game/companions/companionBattleStorage.js";
import { initializeCompanionDuels } from "../src/game/companions/companionDuelStorage.js";
import battleRouter from "../src/api/routes/battles.js";
import battleCommand from "../src/bot/commands/battle.js";
import { handlePracticeButton, syncDiscordDuels } from "../src/bot/companionDuels.js";

const databaseUrl = process.env.TEST_BATTLE_DATABASE_URL;
describe.skipIf(!databaseUrl)("companion battles with PostgreSQL", () => {
    const schema = `test_battle_${process.pid}_${Date.now()}`;
    let admin: pg.Pool;
    let server: Server;
    let url: string;
    let created = false;
    beforeAll(async () => {
        admin = new pg.Pool({ connectionString: databaseUrl });
        await admin.query(`CREATE SCHEMA ${schema}`);
        created = true;
        mocks.pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
        await mocks.pool.query("CREATE TABLE players (id TEXT PRIMARY KEY, data JSONB NOT NULL)");
        await initializeCompanionStorage();
        await initializeCompanionBattles();
        await initializeCompanionDuels();
        await mocks.pool.query(`INSERT INTO players (id, data) VALUES
            ('owner', '{"name":"Owner"}'), ('other', '{"name":"Other Player"}'), ('pve', '{"name":"Practice"}')`);
        await mocks.pool.query("INSERT INTO player_companions (player_id, companion_key, quantity) VALUES ('owner', 'mossprout', 1), ('pve', 'mossprout', 1)");
        await mocks.pool.query("INSERT INTO player_companion_teams (player_id, members) VALUES ('owner', ARRAY['mossprout']), ('pve', ARRAY['mossprout'])");
        await initializeAuctionStorage();
        await initializeCompanionInstances();
        const app = express();
        app.use("/api/battles", battleRouter);
        server = app.listen(0);
        await new Promise<void>(resolve => server.once("listening", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing test server address");
        url = `http://127.0.0.1:${address.port}/api/battles`;
    });
    afterAll(async () => {
        if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        await mocks.pool?.end();
        if (created) await admin.query(`DROP SCHEMA ${schema} CASCADE`);
        await admin?.end();
    });

    test("persists one snapshot and serializes simultaneous starts and moves", async () => {
        const starts = await Promise.allSettled([startBattle("owner"), startBattle("owner")]);
        const successful = starts.filter(result => result.status === "fulfilled");
        expect(successful).toHaveLength(1);
        const current = await getBattle("owner");
        expect(current?.battle.player.team[0].name).toBe("Mossprout");
        expect(["other", "pve"]).toContain(current?.battle.opponent?.id);
        expect(current?.battle).not.toHaveProperty("botAction");
        const moves = await Promise.allSettled([
            updateBattle("owner", current!.id, 0, { move: "rest" }),
            updateBattle("owner", current!.id, 0, { move: "defend" }),
        ]);
        expect(moves.filter(result => result.status === "fulfilled")).toHaveLength(1);
        const rejected = moves.find(result => result.status === "rejected");
        expect(rejected).toMatchObject({ reason: { status: 409 } });
        expect((await getBattle("owner"))?.revision).toBe(1);
    });

    test("shares practice rounds between Discord and the website", async () => {
        const editReply = vi.fn().mockResolvedValue({ id: "practice-board" });
        const messageEdit = vi.fn();
        const client = {
            channels: { fetch: async () => ({ isTextBased: () => true, messages: { fetch: async () => ({ edit: messageEdit }) } }) },
        };
        const base = { inGuild: () => true, deferReply: vi.fn(), user: { id: "pve" }, editReply, channelId: "channel", client };
        await battleCommand.execute({ ...base, options: { getSubcommand: () => "practice" } } as unknown as ChatInputCommandInteraction);
        const current = await getBattle("pve");
        expect(current).not.toBeNull();
        expect((await getDiscordPracticeMessages())[0]).toMatchObject({ playerId: "pve", battleId: current!.id });
        await vi.waitFor(() => expect(messageEdit).toHaveBeenCalled());
        const fromWebsite = await (await fetch(url)).json();
        expect(fromWebsite.match.id).toBe(current!.id);
        expect(fromWebsite.match.battle).not.toHaveProperty("botAction");
        const action = await fetch(`${url}/${current!.id}/action`, {
            method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
            body: JSON.stringify({ move: "rest", revision: 0 }),
        });
        expect(action.status).toBe(200);
        await vi.waitFor(async () => {
            await syncDiscordDuels(client as unknown as import("discord.js").Client);
            expect(messageEdit.mock.calls.at(-1)![0].files[0].description).toContain("Round 2");
        });
        await battleCommand.execute({ ...base, options: { getSubcommand: () => "view" } } as unknown as ChatInputCommandInteraction);
        const resumed = editReply.mock.calls.at(-1)![0];
        expect(resumed).toContain("/channel/practice-board");
        const reply = vi.fn();
        await handlePracticeButton({
            user: { id: "other" }, deferReply: vi.fn(), editReply: reply, client,
            customId: `practice:board:${current!.id}:1:pve:defend`,
        } as unknown as ButtonInteraction);
        expect((await (await fetch(url)).json()).match.revision).toBe(1);
        await handlePracticeButton({
            user: { id: "pve" }, deferReply: vi.fn(), editReply: reply, client,
            customId: `practice:board:${current!.id}:1:pve:defend`,
        } as unknown as ButtonInteraction);
        expect((await (await fetch(url)).json()).match.revision).toBe(2);
        expect(reply.mock.calls[1][0].content).toContain("public board");
        await expect(trackDiscordPracticeMessage("other", current!.id, "channel", "unauthorized")).rejects.toMatchObject({ status: 409 });
        await trackDiscordPracticeMessage("pve", current!.id, "channel", "second");
        expect(await getDiscordPracticeMessages()).toHaveLength(2);
        await mocks.pool!.query(`INSERT INTO players (id,data) VALUES ('rollback','{"name":"Rollback"}')`);
        await mocks.pool!.query("INSERT INTO player_companions (player_id,companion_key,quantity) VALUES ('rollback','mossprout',1)");
        await mocks.pool!.query("INSERT INTO player_companion_teams (player_id,members) VALUES ('rollback',ARRAY['mossprout'])");
        await expect(startBattle("rollback", { channelId: "channel", messageId: "practice-board" })).rejects.toThrow();
        expect(await getBattle("rollback")).toBeNull();
    });
});
