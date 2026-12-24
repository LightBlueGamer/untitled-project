import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import pg from "pg";
import type { ButtonInteraction } from "discord.js";

const mocks = vi.hoisted(() => ({ pool: null as pg.Pool | null, invalidate: vi.fn(async () => {}) }));
vi.mock("../src/core/database.js", () => ({
    getPool: () => {
        if (!mocks.pool) throw new Error("Duel test database is not initialized");
        return mocks.pool;
    },
}));
vi.mock("../src/classes/Player.js", () => ({ default: { invalidate: mocks.invalidate } }));

import accountDeletionSql from "../src/migrations/0007_account_deletion.js";
import { initializeCompanionStorage } from "../src/game/companions/companionStorage.js";
import { initializeAuctionStorage } from "../src/game/economy/auctionStorage.js";
import { initializeCompanionInstances, renameCompanionInstance } from "../src/game/companions/companionInstances.js";
import { getIndividualCompanionTeam } from "../src/game/companions/teamStorage.js";
import { initializeCompanionBattles, startBattle, updateBattle } from "../src/game/companions/companionBattleStorage.js";
import {
    acceptDuelChallenge, cancelDuelChallenge, createDuelChallenge, getDiscordDuelMessages, getDiscordDuelViews,
    getDuel, getDuelStatus, initializeCompanionDuels, joinDuelQueue, removeDiscordDuelMessage, searchDuelPlayers,
    tickCompanionDuels, trackDiscordDuelMessage, updateDuel,
} from "../src/game/companions/companionDuelStorage.js";
import type { CompanionBattle } from "../src/game/companions/companionBattle.js";
import { handleDuelButton } from "../src/bot/companionDuels.js";

const databaseUrl = process.env.TEST_BATTLE_DATABASE_URL;
describe.skipIf(!databaseUrl)("companion PvP with PostgreSQL", () => {
    const schema = `test_duel_${process.pid}_${Date.now()}`;
    let admin: pg.Pool;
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
        await initializeAuctionStorage();
    });
    beforeEach(async () => {
        await mocks.pool!.query(`TRUNCATE companion_duel_discord_messages, companion_duels, companion_duel_challenges, companion_duel_queue,
            companion_battles, player_companion_teams, player_companions, players CASCADE`);
        await mocks.pool!.query(`INSERT INTO players (id,data) VALUES
            ('one','{"name":"One","balance":1000}'),
            ('two','{"name":"Two","balance":1000}'),
            ('three','{"name":"Three","balance":1000}')`);
        await mocks.pool!.query(`INSERT INTO player_companions (player_id,companion_key,quantity) VALUES
            ('one','mossprout',1),('one','coinling',1),('two','sparkit',1),('two','pebblepup',1),('three','mossprout',1)`);
        await mocks.pool!.query(`INSERT INTO player_companion_teams (player_id,members) VALUES
            ('one',ARRAY['mossprout','coinling']),('two',ARRAY['sparkit','pebblepup']),('three',ARRAY['mossprout'])`);
        await mocks.pool!.query("DROP TABLE IF EXISTS mall_companions, companion_team_instances, companion_instances, companion_migrations");
        await initializeCompanionInstances();
        await mocks.pool!.query(accountDeletionSql);
        mocks.invalidate.mockClear();
    });
    afterAll(async () => {
        await mocks.pool?.end();
        if (created) await admin.query(`DROP SCHEMA ${schema} CASCADE`);
        await admin?.end();
    });

    async function balances() {
        const result = await mocks.pool!.query<{ id: string; balance: number }>(
            "SELECT id, (data->>'balance')::numeric AS balance FROM players ORDER BY id",
        );
        return Object.fromEntries(result.rows.map(row => [row.id, Number(row.balance)]));
    }

    async function challenge(wager = 100) {
        const invitation = await createDuelChallenge("one", "two", wager);
        const match = await acceptDuelChallenge("two", invitation.id);
        return match;
    }

    test("new PvE and PvP snapshots use the selected copy's name and Potential without changing active battles", async () => {
        const [copy] = await getIndividualCompanionTeam("one");
        await mocks.pool!.query("UPDATE companion_instances SET hp=31,dmg=1,def=1,spd=1,crit=1 WHERE id=$1", [copy.id]);
        expect(await renameCompanionInstance("one", copy.id, "Sprout")).toBe(true);
        const practice = await startBattle("one");
        expect(practice.battle.player.team[0]).toMatchObject({
            instanceId: copy.id, name: "Sprout", hp: 59, maxHp: 59, stats: { HP: 59, DMG: 12, DEF: 18, SPD: 16, CRIT: 3 },
        });
        await updateBattle("one", practice.id, 0, "forfeit");
        const match = await challenge();
        const before = (await getDuel("one", match.id)).battle.player.team[0];
        expect(before).toMatchObject({ instanceId: copy.id, name: "Sprout", hp: 59, stats: { HP: 59 } });
        await renameCompanionInstance("one", copy.id, "New name");
        await mocks.pool!.query("UPDATE companion_instances SET hp=1 WHERE id=$1", [copy.id]);
        expect((await getDuel("one", match.id)).battle.player.team[0]).toEqual(before);
    });

    test("finds other players by name or ID without exposing the searching player", async () => {
        await mocks.pool!.query(`INSERT INTO players (id,data) VALUES ('unique-123','{}')`);
        expect(await searchDuelPlayers("one", "Tw")).toEqual([{ id: "two", name: "Two" }]);
        expect(await searchDuelPlayers("one", "QUE-123")).toEqual([{ id: "unique-123", name: "Player" }]);
        expect(await searchDuelPlayers("one", "one")).toEqual([]);
        await expect(searchDuelPlayers("one", "x".repeat(101))).rejects.toMatchObject({ status: 400 });
    });

    test("escrows equal bets, hides submitted moves and pays exactly once after a simultaneous round", async () => {
        const match = await challenge();
        expect(await balances()).toMatchObject({ one: 900, two: 900 });
        expect(match.battle.player.team.map(member => member.key)).toEqual(["sparkit", "pebblepup"]);
        expect(match.battle.bot.team[1]).toBeNull();
        const one = await getDuel("one", match.id);
        expect(one.battle.bot.team[1]).toBeNull();
        await expect(getDuel("three", match.id)).rejects.toMatchObject({ status: 404 });
        const chosen = await updateDuel("one", match.id, 0, { move: "switch", slot: 1 });
        expect(chosen.submitted).toBe(true);
        const other = await getDuel("two", match.id);
        expect(other.opponentSubmitted).toBe(true);
        expect(JSON.stringify(other)).not.toContain('"move":"switch"');
        expect(other.battle.bot.team[1]).toBeNull();
        await expect(updateDuel("one", match.id, 0, { move: "attack" })).rejects.toMatchObject({ status: 409 });
        const resolved = await updateDuel("two", match.id, 0, { move: "rest" });
        expect(resolved.revision).toBe(1);
        expect(resolved.battle.bot.team[1]?.name).toBe("Coinling");
        expect(resolved.battle.events?.[0].side).toBe("bot");
        await expect(updateDuel("one", match.id, 0, { move: "attack" })).rejects.toMatchObject({ status: 409 });

        const saved = await mocks.pool!.query<{ state: CompanionBattle }>("SELECT state FROM companion_duels WHERE id=$1", [match.id]);
        const state = saved.rows[0].state;
        state.player.team[state.player.active].stats.DMG = 10000;
        state.player.team[state.player.active].stats.SPD = 1000;
        state.bot.team.forEach(member => { member.hp = 0; });
        state.bot.team[state.bot.active].hp = 1;
        await mocks.pool!.query("UPDATE companion_duels SET state=$2::jsonb WHERE id=$1", [match.id, JSON.stringify(state)]);
        const simultaneous = await Promise.all([
            updateDuel("one", match.id, 1, { move: "attack" }),
            updateDuel("two", match.id, 1, { move: "rest" }),
        ]);
        expect(simultaneous.some(result => result.battle.result)).toBe(true);
        expect((await getDuel("one", match.id)).battle.result).toBe("win");
        expect((await getDuel("two", match.id)).battle.result).toBe("loss");
        expect(await balances()).toMatchObject({ one: 1100, two: 900 });
        await tickCompanionDuels();
        await getDuel("one", match.id);
        expect(await balances()).toMatchObject({ one: 1100, two: 900 });
        expect(mocks.invalidate).toHaveBeenCalledWith("one");
        expect(mocks.invalidate).toHaveBeenCalledWith("two");
    });

    test("public buttons enforce participation and resolve private choices from both players", async () => {
        const match = await challenge(0);
        const reply = vi.fn();
        const client = {};
        const click = async (user: string, customId: string) => handleDuelButton({
            user: { id: user }, customId, client, editReply: reply,
            deferReply: vi.fn(), deferUpdate: vi.fn(),
        } as unknown as ButtonInteraction);
        await click("three", `duel:board:${match.id}:0:shared:attack`);
        expect(reply.mock.calls.at(-1)![0].content).toContain("Battle not found");
        expect((await getDuel("one", match.id)).submitted).toBe(false);
        await click("one", `duel:board:${match.id}:0:shared:switch`);
        expect(reply.mock.calls.at(-1)![0].components[0].toJSON().components[0].label).toBe("Coinling");
        await click("one", `duel:boardpick:${match.id}:0:one:1`);
        const other = await getDuel("two", match.id);
        expect(other.opponentSubmitted).toBe(true);
        expect(other.battle.bot.team[1]).toBeNull();
        expect(JSON.stringify(other)).not.toContain('"move":"switch"');
        await click("two", `duel:board:${match.id}:0:shared:rest`);
        const resolved = await getDuel("two", match.id);
        expect(resolved.revision).toBe(1);
        expect(resolved.battle.bot.team[1]?.name).toBe("Coinling");
    });

    test.each(["one", "neither"] as const)("settles a %s-player timeout exactly once", async submitted => {
        const match = await challenge();
        if (submitted === "one") await updateDuel("one", match.id, 0, { move: "defend" });
        await mocks.pool!.query("UPDATE companion_duels SET deadline=clock_timestamp()-interval '1 second' WHERE id=$1", [match.id]);
        await tickCompanionDuels();
        await tickCompanionDuels();
        expect((await getDuel("one", match.id)).battle.result).toBe(submitted === "one" ? "win" : "draw");
        expect((await getDuel("two", match.id)).battle.result).toBe(submitted === "one" ? "loss" : "draw");
        expect(await balances()).toMatchObject(submitted === "one" ? { one: 1100, two: 900 } : { one: 1000, two: 1000 });
    });

    test("retains and later claims winnings that exceed the balance limit", async () => {
        await mocks.pool!.query("UPDATE players SET data=jsonb_set(data,'{balance}','9007199254740991'::jsonb) WHERE id='one'");
        const match = await challenge();
        await updateDuel("two", match.id, 0, "forfeit");
        expect((await getDuelStatus("one")).owed).toBe("100");
        await mocks.pool!.query("UPDATE players SET data=jsonb_set(data,'{balance}','9007199254740981'::jsonb) WHERE id='one'");
        expect((await getDuelStatus("one")).owed).toBe("90");
        expect((await balances()).one).toBe(Number.MAX_SAFE_INTEGER);
    });

    test("matches queued players only once and prevents simultaneous practice battles", async () => {
        expect((await joinDuelQueue("one")).queued).toBe(true);
        const joined = await Promise.allSettled([joinDuelQueue("two"), joinDuelQueue("three")]);
        expect(joined.filter(result => result.status === "fulfilled")).toHaveLength(2);
        const active = await getDuelStatus("one");
        expect(active.match).not.toBeNull();
        await expect(startBattle("one")).rejects.toMatchObject({ status: 409 });
        const count = await mocks.pool!.query<{ count: string }>("SELECT count(*)::text FROM companion_duels WHERE status='active'");
        expect(count.rows[0].count).toBe("1");
    });

    test("does not escrow an unaccepted challenge or permit an offline challenger", async () => {
        const invitation = await createDuelChallenge("one", "two", 100);
        expect(await balances()).toMatchObject({ one: 1000, two: 1000 });
        await mocks.pool!.query("UPDATE companion_duel_challenges SET last_seen=clock_timestamp()-interval '16 seconds' WHERE id=$1", [invitation.id]);
        await expect(acceptDuelChallenge("two", invitation.id)).rejects.toMatchObject({ status: 409 });
        expect(await balances()).toMatchObject({ one: 1000, two: 1000 });
    });

    test("keeps Discord challenges for ten minutes and connects website acceptance to the tracked message", async () => {
        const invitation = await createDuelChallenge("one", "two", 100, { channelId: "channel", messageId: "message" });
        await mocks.pool!.query("UPDATE companion_duel_challenges SET last_seen=clock_timestamp()-interval '30 seconds' WHERE id=$1", [invitation.id]);
        await tickCompanionDuels();
        expect((await getDuelStatus("two")).challenges[0]).toMatchObject({ id: invitation.id, wager: 100, incoming: true });
        const match = await acceptDuelChallenge("two", invitation.id);
        const tracked = (await getDiscordDuelMessages())[0];
        expect(tracked).toMatchObject({ owner_id: "one", challenge_id: null, duel_id: match.id });
        await removeDiscordDuelMessage("channel", "message", invitation.id, null);
        expect(await getDiscordDuelMessages()).toHaveLength(1);
        await updateDuel("one", match.id, 0, { move: "switch", slot: 1 });
        const views = await getDiscordDuelViews("two", match.id);
        expect(views.first.opponentSubmitted).toBe(true);
        expect(views.first.battle.bot.team[1]).toBeNull();
        expect(JSON.stringify(views.first)).not.toContain('"move":"switch"');
        await expect(getDiscordDuelViews("three", match.id)).rejects.toMatchObject({ status: 404 });
        await updateDuel("two", match.id, 0, { move: "rest" });
        expect((await getDiscordDuelViews("two", match.id)).first.battle.bot.team[1]?.name).toBe("Coinling");
    });

    test("tracks website challenges or active duels only for their participants", async () => {
        const invitation = await createDuelChallenge("one", "two", 0);
        await expect(trackDiscordDuelMessage("three", "channel", "bad", { challengeId: invitation.id }))
            .rejects.toMatchObject({ status: 409 });
        await trackDiscordDuelMessage("two", "channel", "challenge", { challengeId: invitation.id });
        const match = await acceptDuelChallenge("two", invitation.id);
        await expect(trackDiscordDuelMessage("three", "channel", "bad", { duelId: match.id })).rejects.toMatchObject({ status: 404 });
        await trackDiscordDuelMessage("two", "channel", "battle", { duelId: match.id });
        expect((await getDiscordDuelMessages()).map(row => row.duel_id)).toEqual([match.id, match.id]);
        await updateDuel("one", match.id, 0, "forfeit");
        await expect(trackDiscordDuelMessage("two", "channel", "late", { duelId: match.id }))
            .rejects.toMatchObject({ status: 409 });
    });

    test("expires Discord challenges after ten minutes without taking stakes", async () => {
        const invitation = await createDuelChallenge("one", "two", 100, { channelId: "channel", messageId: "message" });
        await mocks.pool!.query("UPDATE companion_duel_challenges SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [invitation.id]);
        await tickCompanionDuels();
        await expect(acceptDuelChallenge("two", invitation.id)).rejects.toMatchObject({ status: 409 });
        expect(await balances()).toMatchObject({ one: 1000, two: 1000 });
    });

    test("rolls back both stakes if a player can no longer afford an accepted challenge", async () => {
        const invitation = await createDuelChallenge("one", "two", 100);
        await mocks.pool!.query("UPDATE players SET data=jsonb_set(data,'{balance}','50'::jsonb) WHERE id='two'");
        await expect(acceptDuelChallenge("two", invitation.id)).rejects.toMatchObject({ status: 409 });
        expect(await balances()).toMatchObject({ one: 1000, two: 50 });
        expect(mocks.invalidate).not.toHaveBeenCalled();
        const rows = await mocks.pool!.query("SELECT id FROM companion_duels");
        expect(rows.rowCount).toBe(0);
    });

    test("rejects canceled and expired challenges without taking a stake", async () => {
        const canceled = await createDuelChallenge("one", "two", 100);
        await expect(cancelDuelChallenge("three", canceled.id)).rejects.toMatchObject({ status: 404 });
        await cancelDuelChallenge("one", canceled.id);
        await expect(acceptDuelChallenge("two", canceled.id)).rejects.toMatchObject({ status: 409 });
        const expired = await createDuelChallenge("one", "two", 100);
        await mocks.pool!.query("UPDATE companion_duel_challenges SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [expired.id]);
        await expect(acceptDuelChallenge("two", expired.id)).rejects.toMatchObject({ status: 409 });
        expect(await balances()).toMatchObject({ one: 1000, two: 1000 });
    });

    test("does not match stale queue entries and enforces deadlines on submission", async () => {
        await joinDuelQueue("one");
        await mocks.pool!.query("UPDATE companion_duel_queue SET last_seen=clock_timestamp()-interval '16 seconds' WHERE player_id='one'");
        expect((await joinDuelQueue("two")).queued).toBe(true);
        await getDuelStatus("one");
        const match = (await joinDuelQueue("one")).match!;
        await updateDuel("one", match.id, 0, { move: "rest" });
        await mocks.pool!.query("UPDATE companion_duels SET deadline=clock_timestamp()-interval '1 millisecond' WHERE id=$1", [match.id]);
        const late = await updateDuel("two", match.id, 0, { move: "attack" });
        expect(late.battle.result).toBe("loss");
        expect(late.reason).toContain("time");
    });

    test("serializes concurrent practice and player battle starts", async () => {
        await joinDuelQueue("two");
        const starts = await Promise.allSettled([startBattle("one"), joinDuelQueue("one")]);
        expect(starts.filter(result => result.status === "fulfilled")).toHaveLength(1);
        const practice = await mocks.pool!.query("SELECT 1 FROM companion_battles WHERE player_id='one' AND state->>'result' IS NULL");
        const pvp = await mocks.pool!.query("SELECT 1 FROM companion_duels WHERE status='active' AND (player_one='one' OR player_two='one')");
        expect((practice.rowCount ?? 0) + (pvp.rowCount ?? 0)).toBe(1);
    });
});
