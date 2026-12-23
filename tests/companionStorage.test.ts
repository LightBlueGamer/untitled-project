import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import pg from "pg";
import type { Client } from "discord.js";

const mocks = vi.hoisted(() => ({ pool: null as pg.Pool | null }));
vi.mock("../src/core/database.js", () => ({
    getPool: () => {
        if (!mocks.pool) throw new Error("Test database is not initialized");
        return mocks.pool;
    },
    getCache: () => ({ del: async () => 1, set: async () => "OK" }),
}));

import {
    getCompanionCirculation,
    getCompanionChannelState,
    equipCompanion,
    unequipCompanion,
    catchCompanionEncounter,
    createCompanionEncounter,
    expireCompanionEncounter,
    getOpenCompanionEncounters,
    setEncounterMessage,
    getPlayerCompanions,
    initializeCompanionStorage,
    loseCompanion,
    obtainCompanion,
    saveCompanionChannelState,
} from "../src/game/companions/companionStorage.js";
import Player, { PlayerConflictError } from "../src/classes/Player.js";
import { getPrestigeBuff } from "../src/resources/functions.js";
import { consumePlayerItem, equipPlayerTool, getPlayerItemBonuses, getPlayerScavengeState, initializeItemStorage, sellPlayerItem, sellPlayerItems, unequipPlayerTool } from "../src/game/items/itemStorage.js";
import { initializeAuctionStorage } from "../src/game/economy/auctionStorage.js";
import { initializeCompanionInstances } from "../src/game/companions/companionInstances.js";
import { useLootboxBoost } from "../src/game/items/lootboxStorage.js";
import { initializeVoteStorage } from "../src/game/players/voteStorage.js";
import { initializeAssetHighlights } from "../src/game/players/assetHighlights.js";
import { initializeBaseStorage } from "../src/game/base/baseStorage.js";
import { initializeTradeStorage } from "../src/game/economy/tradeStorage.js";

const databaseUrl = process.env.TEST_POSTGRES_URL;
const integration = databaseUrl ? describe : describe.skip;

integration("companion storage with PostgreSQL", () => {
    const schema = `test_companions_${process.pid}_${Date.now()}`;
    let admin: pg.Pool;

    beforeAll(async () => {
        admin = new pg.Pool({ connectionString: databaseUrl });
        await admin.query(`CREATE SCHEMA ${schema}`);
        mocks.pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
        await mocks.pool.query("CREATE TABLE players (id TEXT PRIMARY KEY, data JSONB NOT NULL)");
        await initializeAssetHighlights();
        await initializeCompanionStorage();
        await initializeCompanionStorage();
        await initializeItemStorage();
        await initializeAuctionStorage();
        await initializeCompanionInstances();
        await initializeBaseStorage();
        await initializeTradeStorage();
        await initializeVoteStorage();
        await mocks.pool.query(`INSERT INTO players (id, data) VALUES ('player-a', '{}'), ('player-b', '{}')`);
    });

    afterAll(async () => {
        await mocks.pool?.end();
        if (admin) {
            await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
            await admin.end();
        }
    });

    test("concurrent obtains and losses maintain inventory and circulation", async () => {
        await Promise.all(Array.from({ length: 20 }, () => obtainCompanion("player-a", "mossprout")));
        await obtainCompanion("player-b", "mossprout");
        expect(await getPlayerCompanions("player-a")).toEqual([{ key: "mossprout", quantity: 20 }]);
        expect(await getCompanionCirculation()).toEqual([{ key: "mossprout", quantity: "21" }]);
        await Promise.all(Array.from({ length: 10 }, () => loseCompanion("player-a", "mossprout")));
        const remaining = await Promise.allSettled(
            Array.from({ length: 15 }, () => loseCompanion("player-a", "mossprout")),
        );
        expect(remaining.filter(result => result.status === "fulfilled")).toHaveLength(10);
        expect(remaining.filter(result => result.status === "rejected")).toHaveLength(5);
        expect(await getPlayerCompanions("player-a")).toEqual([]);
        expect(await getPlayerCompanions("player-b")).toEqual([{ key: "mossprout", quantity: 1 }]);
        expect(await getCompanionCirculation()).toEqual([{ key: "mossprout", quantity: "1" }]);
        const events = await mocks.pool!.query<{ total: string; count: string }>(
            "SELECT sum(quantity_change)::text AS total, count(*)::text AS count FROM companion_events",
        );
        expect(events.rows[0]).toEqual({ total: "1", count: "41" });
    });

    test("persists channel appearance chance and last sender", async () => {
        await saveCompanionChannelState("channel-persistent", { chance: 73, lastUserId: "last-sender" });
        expect(await getCompanionChannelState("channel-persistent")).toEqual({
            chance: 73,
            lastUserId: "last-sender",
        });
        await saveCompanionChannelState("channel-persistent", { chance: 80, lastUserId: "next-sender" });
        expect(await getCompanionChannelState("channel-persistent")).toEqual({
            chance: 80,
            lastUserId: "next-sender",
        });
    });

    test("rollbacks, invalid keys and absent players never leave events", async () => {
        const client = await mocks.pool!.connect();
        try {
            await client.query("BEGIN");
            await client.query(
                "INSERT INTO player_companions VALUES ($1, $2, 1)",
                ["player-a", "coinling"],
            );
            await client.query("ROLLBACK");
        } finally {
            client.release();
        }
        await expect(obtainCompanion("missing", "coinling")).rejects.toThrow();
        await expect(obtainCompanion("player-a", "not-a-companion")).rejects.toThrow("Unknown companion");
        await expect(loseCompanion("player-a", "coinling")).rejects.toThrow("does not own");
        expect(await getPlayerCompanions("player-a")).toEqual([]);
        expect(await getCompanionCirculation()).toEqual([{ key: "mossprout", quantity: "1" }]);
    });

    test("ordinary player saves do not replace companion inventory", async () => {
        await mocks.pool!.query(`UPDATE players SET data = '{"level": 2}' WHERE id = 'player-b'`);
        expect(await getPlayerCompanions("player-b")).toEqual([{ key: "mossprout", quantity: 1 }]);
        expect(await loseCompanion("player-b", "mossprout")).toBe(0);
        expect(await getCompanionCirculation()).toEqual([{ key: "mossprout", quantity: "0" }]);
    });

    test("prestige buffs and pending choices survive PostgreSQL reloads", async () => {
        await mocks.pool!.query(`INSERT INTO players (id, data) VALUES ('prestige-test', '{"name":"Test","level":10,"skillPoints":9}')`);
        const player = await Player.findById("prestige-test");
        if (!player) throw new Error("Missing test player");
        const choices = [getPrestigeBuff("17"), getPrestigeBuff("23"), getPrestigeBuff("27")];
        await player.addTemporaryPrestigeBuffData(choices).save();
        const loaded = await Player.findById("prestige-test");
        if (!loaded) throw new Error("Missing reloaded player");
        expect(loaded.temporaryPrestigeBuffData?.map(choice => choice.id)).toEqual([17, 23, 27]);
        loaded.prestige().clearTemporaryPrestigeBuffData();
        getPrestigeBuff("17").buff(loaded);
        getPrestigeBuff("23").buff(loaded);
        getPrestigeBuff("27").buff(loaded);
        await loaded.save();
        const after = await Player.findById("prestige-test");
        if (!after) throw new Error("Missing prestiged player");
        expect(after.prestigeLevel).toBe(1);
        expect(after.skillPoints).toBe(3);
        expect(after.prestigeExperienceFlat).toBe(3);
        expect(after.prestigeCompanionSpawnMultiplier).toBeCloseTo(1.05);
        expect(after.temporaryPrestigeBuffData).toEqual([]);
    });

    test("player instances expose durable inventory without stale saves overwriting it", async () => {
        await mocks.pool!.query(`INSERT INTO players (id, data) VALUES ('player-c', '{"name":"Test","level":10}')`);
        const stale = await Player.findById("player-c");
        const player = await Player.findById("player-c");
        if (!stale || !player) throw new Error("Missing test player");
        expect(player.companions).toEqual([]);
        expect(await player.obtainCompanion("mossprout")).toBe(1);
        expect(await player.obtainCompanion("mossprout")).toBe(2);
        expect(await player.obtainCompanion("coinling")).toBe(1);
        expect(player.toJSON().companions).toEqual([
            { key: "coinling", quantity: 1 }, { key: "mossprout", quantity: 2 },
        ]);
        const snapshot = player.companions;
        Object.assign(snapshot[0], { quantity: 999 });
        expect(player.companions[0].quantity).toBe(1);
        stale.addBalance(10);
        await stale.save();
        const loaded = await Player.findById("player-c");
        if (!loaded) throw new Error("Missing test player");
        expect(loaded.companions).toEqual(player.companions);
        expect((await Player.findAll()).find(item => item.id === "player-c")?.companions).toEqual(player.companions);
        loaded.prestige();
        await loaded.save();
        expect((await Player.findById("player-c"))?.companions).toEqual(player.companions);
        expect(await player.loseCompanion("coinling")).toBe(0);
        expect(player.companions).toEqual([{ key: "mossprout", quantity: 2 }]);
        await expect(player.loseCompanion("coinling")).rejects.toThrow("does not own");
        expect(player.companions).toEqual([{ key: "mossprout", quantity: 2 }]);
        await Promise.all(Array.from({ length: 10 }, () => player.obtainCompanion("mossprout")));
        expect(player.companions).toEqual([{ key: "mossprout", quantity: 12 }]);
        expect((await Player.findById("player-c"))?.companions).toEqual(player.companions);
        const row = await mocks.pool!.query<{ data: Record<string, unknown> }>(
            "SELECT data FROM players WHERE id = 'player-c'",
        );
        expect(row.rows[0].data).not.toHaveProperty("companions");
    });

    test("player creation and concurrent-insert fallback hydrate inventory", async () => {
        const discord = { users: { fetch: async () => ({ username: "Test" }) } } as Client;
        const created = await Player.get("player-new", discord);
        expect(created.companions).toEqual([]);
        await obtainCompanion("player-new", "coinling");
        const lookup = vi.spyOn(Player, "findById").mockResolvedValueOnce(null);
        try {
            const existing = await Player.get("player-new", discord);
            expect(existing.companions).toEqual([{ key: "coinling", quantity: 1 }]);
        } finally {
            lookup.mockRestore();
        }
    });

    test("equipment requires ownership, survives stale saves and prestige, and clears on final loss", async () => {
        await mocks.pool!.query(`INSERT INTO players (id, data) VALUES ('player-equip', '{"name":"Test","level":10}')`);
        const stale = await Player.findById("player-equip");
        if (!stale) throw new Error("Missing test player");
        expect(await equipCompanion("player-equip", "mossprout")).toBe("unowned");
        await obtainCompanion("player-equip", "mossprout");
        await obtainCompanion("player-equip", "mossprout");
        expect(await equipCompanion("player-equip", "mossprout")).toBe("equipped");
        stale.addBalance(1);
        await stale.save();
        expect(stale.equippedCompanion).toBe("mossprout");
        const active = await Player.findById("player-equip");
        if (!active) throw new Error("Missing test player");
        active.prestige();
        await active.save();
        expect((await Player.findById("player-equip"))?.equippedCompanion).toBe("mossprout");
        expect(await loseCompanion("player-equip", "mossprout")).toBe(1);
        expect((await Player.findById("player-equip"))?.equippedCompanion).toBe("mossprout");
        expect(await loseCompanion("player-equip", "mossprout")).toBe(0);
        expect((await Player.findById("player-equip"))?.equippedCompanion).toBeNull();
        const unowned = await Promise.all([equipCompanion("player-equip", "mossprout"), equipCompanion("player-equip", "coinling")]);
        expect(unowned).toEqual(["unowned", "unowned"]);
    });

    test("slots, concurrent equips, explicit unequip, and prestige capacity are enforced", async () => {
        await mocks.pool!.query(`INSERT INTO players (id, data) VALUES
            ('player-slots', '{"name":"Test","level":10,"skills":["companion_bond"],"prestigeCompanionSlot":true}')`);
        for (const key of ["mossprout", "coinling", "sparkit", "runowl"]) await obtainCompanion("player-slots", key);
        expect(await equipCompanion("player-slots", "mossprout")).toBe("equipped");
        expect(await equipCompanion("player-slots", "mossprout")).toBe("already-equipped");
        const results = await Promise.all(["coinling", "sparkit", "runowl"].map(key => equipCompanion("player-slots", key)));
        expect(results.filter(result => result === "equipped")).toHaveLength(2);
        expect(results.filter(result => result === "full")).toHaveLength(1);
        const player = await Player.findById("player-slots");
        if (!player) throw new Error("Missing test player");
        expect(player.equippedCompanions).toHaveLength(3);
        const expected = player.equippedCompanions.slice(0, 2);
        player.prestige();
        await player.save();
        const after = await Player.findById("player-slots");
        if (!after) throw new Error("Missing prestiged player");
        expect(after.companionSlots).toBe(2);
        expect(after.equippedCompanions).toEqual(expected);
        expect(await unequipCompanion("player-slots", expected[1])).toBe("unequipped");
        expect(await unequipCompanion("player-slots", expected[1])).toBe("not-equipped");
        expect((await Player.findById("player-slots"))?.equippedCompanions).toEqual([expected[0]]);
    });

    test("companion replacements preserve other slots and reject stale or unowned choices", async () => {
        await mocks.pool!.query(`INSERT INTO players (id, data) VALUES
            ('replace-companion', '{"prestigeCompanionSlot":true}')`);
        for (const key of ["mossprout", "coinling", "sparkit", "runowl"]) await obtainCompanion("replace-companion", key);
        await equipCompanion("replace-companion", "mossprout");
        await equipCompanion("replace-companion", "coinling");
        expect(await equipCompanion("replace-companion", "sparkit")).toBe("full");
        expect(await equipCompanion("replace-companion", "sparkit", "coinling")).toBe("equipped");
        expect((await Player.findById("replace-companion"))?.equippedCompanions).toEqual(["mossprout", "sparkit"]);
        expect(await equipCompanion("replace-companion", "runowl", "coinling")).toBe("stale");
        await loseCompanion("replace-companion", "runowl");
        expect(await equipCompanion("replace-companion", "runowl", "mossprout")).toBe("unowned");
        await obtainCompanion("replace-companion", "runowl");
        await unequipCompanion("replace-companion", "sparkit");
        expect(await equipCompanion("replace-companion", "runowl", "mossprout")).toBe("stale");
        await equipCompanion("replace-companion", "coinling");
        const concurrent = await Promise.all([
            equipCompanion("replace-companion", "sparkit", "mossprout"),
            equipCompanion("replace-companion", "runowl", "mossprout"),
        ]);
        expect(concurrent.sort()).toEqual(["equipped", "stale"]);
        const equipped = (await Player.findById("replace-companion"))!.equippedCompanions;
        expect(equipped).toHaveLength(2);
        expect(equipped).toContain("coinling");
    });

    test("concurrent loss cannot leave an unowned companion equipped", async () => {
        await mocks.pool!.query(`INSERT INTO players (id, data) VALUES ('replace-companion-loss', '{}')`);
        await obtainCompanion("replace-companion-loss", "mossprout");
        await obtainCompanion("replace-companion-loss", "sparkit");
        await equipCompanion("replace-companion-loss", "mossprout");
        const [result] = await Promise.all([
            equipCompanion("replace-companion-loss", "sparkit", "mossprout"),
            loseCompanion("replace-companion-loss", "sparkit"),
        ]);
        expect(["equipped", "unowned"]).toContain(result);
        expect((await Player.findById("replace-companion-loss"))?.equippedCompanions).not.toContain("sparkit");
    });

    test("tool replacements are atomic and use current slots instead of stale profile data", async () => {
        await mocks.pool!.query(`INSERT INTO players (id, data) VALUES
            ('replace-tool', '{"skills":["tool_mastery"]}')`);
        for (const key of ["iron_pick", "field_satchel", "moonlit_sieve", "amber_lantern"]) {
            await mocks.pool!.query("INSERT INTO player_items VALUES ($1, $2, 1)", ["replace-tool", key]);
        }
        expect(await equipPlayerTool("replace-tool", "iron_pick")).toBe("equipped");
        expect(await equipPlayerTool("replace-tool", "field_satchel")).toBe("equipped");
        expect((await getPlayerScavengeState("replace-tool", 1)).equippedTools).toEqual(["iron_pick", "field_satchel"]);
        expect(await equipPlayerTool("replace-tool", "moonlit_sieve")).toBe("full");
        expect(await equipPlayerTool("replace-tool", "moonlit_sieve", "iron_pick")).toBe("equipped");
        expect((await getPlayerScavengeState("replace-tool")).equippedTools).toEqual(["moonlit_sieve", "field_satchel"]);
        expect(await equipPlayerTool("replace-tool", "amber_lantern", "iron_pick")).toBe("stale");
        await mocks.pool!.query("DELETE FROM player_items WHERE player_id = $1 AND item_key = $2", ["replace-tool", "amber_lantern"]);
        expect(await equipPlayerTool("replace-tool", "amber_lantern", "field_satchel")).toBe("unowned");
        await mocks.pool!.query("INSERT INTO player_items VALUES ($1, $2, 1)", ["replace-tool", "amber_lantern"]);
        await unequipPlayerTool("replace-tool", "field_satchel");
        expect(await equipPlayerTool("replace-tool", "amber_lantern", "moonlit_sieve")).toBe("stale");
        await equipPlayerTool("replace-tool", "iron_pick");
        const concurrent = await Promise.all([
            equipPlayerTool("replace-tool", "field_satchel", "iron_pick"),
            equipPlayerTool("replace-tool", "amber_lantern", "iron_pick"),
        ]);
        expect(concurrent.sort()).toEqual(["equipped", "stale"]);
        const equipped = (await getPlayerScavengeState("replace-tool")).equippedTools;
        expect(equipped).toHaveLength(2);
        expect(equipped).toContain("moonlit_sieve");
        await mocks.pool!.query(`UPDATE players SET data = jsonb_set(data, '{skills}', '[]'::jsonb) WHERE id = 'replace-tool'`);
        expect(await equipPlayerTool("replace-tool", "iron_pick", "moonlit_sieve")).toBe("stale");
        expect((await getPlayerScavengeState("replace-tool", 2)).equippedTools).toHaveLength(1);
    });

    test("concurrent sale cannot leave an unowned tool equipped", async () => {
        await mocks.pool!.query(`INSERT INTO players (id, data) VALUES ('replace-tool-sale', '{}')`);
        await mocks.pool!.query("INSERT INTO player_items VALUES ($1, $2, 1), ($1, $3, 1)", ["replace-tool-sale", "iron_pick", "field_satchel"]);
        await equipPlayerTool("replace-tool-sale", "iron_pick");
        const [result, sale] = await Promise.all([
            equipPlayerTool("replace-tool-sale", "field_satchel", "iron_pick"),
            sellPlayerItem("replace-tool-sale", "field_satchel", 1, undefined, true),
        ]);
        expect(["equipped", "unowned"]).toContain(result);
        expect(["sold", "equipped"]).toContain(sale.status);
        const equipped = (await getPlayerScavengeState("replace-tool-sale")).equippedTools;
        if (sale.status === "sold") expect(equipped).not.toContain("field_satchel");
        else expect(equipped).toContain("field_satchel");
    });

    test("bulk sale protects tools and atomically sells other inventory", async () => {
        await mocks.pool!.query(`INSERT INTO players (id, data) VALUES ('bulk-sale', '{"balance":10}')`);
        await mocks.pool!.query("INSERT INTO player_items VALUES ($1, $2, 1), ($1, $3, 3)", ["bulk-sale", "iron_pick", "wild_berries"]);
        await equipPlayerTool("bulk-sale", "iron_pick");
        const protectedTool = await sellPlayerItems("bulk-sale", [{ item: "iron_pick", quantity: 1 }, { item: "wild_berries", quantity: 1 }]);
        expect(protectedTool).toEqual({ status: "protected", key: "iron_pick" });
        const rejected = await sellPlayerItems("bulk-sale", [{ item: "wild_berries", quantity: 4 }]);
        expect(rejected).toEqual({ status: "unowned", key: "wild_berries", owned: 3 });
        expect((await getPlayerScavengeState("bulk-sale")).equippedTools).toEqual(["iron_pick"]);
        expect((await Player.findById("bulk-sale"))?.balance).toBe(10);
        const sale = await sellPlayerItems("bulk-sale", [{ item: "wild_berries", quantity: 2 }]);
        expect(sale.status).toBe("sold");
        if (sale.status !== "sold") throw new Error("Expected successful sale");
        expect(sale.items.map(item => item.unequipped)).toEqual([false]);
        expect((await getPlayerScavengeState("bulk-sale")).equippedTools).toEqual(["iron_pick"]);
        expect((await Player.findById("bulk-sale"))?.balance).toBe(10 + sale.proceeds);
        expect((await mocks.pool!.query("SELECT item_key, quantity FROM player_items WHERE player_id = $1", ["bulk-sale"])).rows)
            .toEqual([{ item_key: "iron_pick", quantity: 1 }, { item_key: "wild_berries", quantity: 1 }]);
    });

    test("bulk sale cannot include an equipped tool during a concurrent consumable use", async () => {
        await mocks.pool!.query(`INSERT INTO players (id, data) VALUES ('bulk-use-race', '{}')`);
        await mocks.pool!.query("INSERT INTO player_items VALUES ($1, $2, 1), ($1, $3, 1)", ["bulk-use-race", "iron_pick", "wild_berries"]);
        await equipPlayerTool("bulk-use-race", "iron_pick");
        const [sale, used] = await Promise.all([
            sellPlayerItems("bulk-use-race", [{ item: "iron_pick", quantity: 1 }, { item: "wild_berries", quantity: 1 }]),
            consumePlayerItem("bulk-use-race", "wild_berries"),
        ]);
        expect(sale).toEqual({ status: "protected", key: "iron_pick" });
        expect(used).toMatchObject({ status: "used" });
        expect((await getPlayerScavengeState("bulk-use-race")).equippedTools).toEqual(["iron_pick"]);
        expect(await getPlayerItemBonuses("bulk-use-race")).toMatchObject([{ type: "scavengeRarity", multiplier: 1.05 }]);
    });

    test("using overlapping consumables stacks chance bonuses additively and rarity bonuses multiplicatively", async () => {
        await mocks.pool!.query(`INSERT INTO players (id, data) VALUES ('use-stack', '{}')`);
        await mocks.pool!.query("INSERT INTO player_items VALUES ($1, $2, 3), ($1, $3, 2)", ["use-stack", "trail_rations", "wild_berries"]);
        expect(await consumePlayerItem("use-stack", "trail_rations")).toMatchObject({ status: "used" });
        expect(await consumePlayerItem("use-stack", "trail_rations")).toMatchObject({ status: "used" });
        expect(await consumePlayerItem("use-stack", "wild_berries")).toMatchObject({ status: "used" });
        expect(await consumePlayerItem("use-stack", "wild_berries")).toMatchObject({ status: "used" });
        const bonuses = await getPlayerItemBonuses("use-stack");
        expect(bonuses.find(bonus => bonus.type === "extraFindChance")?.multiplier).toBeCloseTo(0.10);
        expect(bonuses.find(bonus => bonus.type === "scavengeRarity")?.multiplier).toBeCloseTo(1.05 * 1.05);
        await mocks.pool!.query("UPDATE player_item_bonuses SET expires_at = now() - interval '1 minute' WHERE player_id = $1 AND bonus_type = 'extraFindChance'", ["use-stack"]);
        expect(await consumePlayerItem("use-stack", "trail_rations")).toMatchObject({ status: "used" });
        expect((await getPlayerItemBonuses("use-stack")).find(bonus => bonus.type === "extraFindChance")?.multiplier).toBeCloseTo(0.05);
        expect(await consumePlayerItem("use-stack", "trail_rations")).toBe("unowned");
    });

    test("boost skills apply at activation without changing existing bonuses", async () => {
        const id = "boost-skills";
        await mocks.pool!.query("INSERT INTO players (id, data) VALUES ($1, '{}')", [id]);
        await mocks.pool!.query("INSERT INTO player_items VALUES ($1, 'trail_rations', 2), ($1, 'wild_berries', 1)", [id]);
        const boosts = await mocks.pool!.query<{ id: string }>(
            "INSERT INTO player_lootbox_boosts (player_id, bonus_type, multiplier, duration_minutes) VALUES ($1, 'lootboxFind', 1.2, 30), ($1, 'lootboxFind', 1.2, 30) RETURNING id::text",
            [id],
        );
        expect(await consumePlayerItem(id, "trail_rations")).toMatchObject({ status: "used", bonus: { multiplier: 0.05, durationMinutes: 25 } });
        const before = await mocks.pool!.query<{ multiplier: number; expires: number }>(
            "SELECT multiplier, extract(epoch FROM expires_at)::float8 AS expires FROM player_item_bonuses WHERE player_id=$1 AND bonus_type='extraFindChance'", [id],
        );
        await mocks.pool!.query("UPDATE players SET data = $2::jsonb WHERE id = $1", [id, JSON.stringify({ skills: ["boost_duration_1", "boost_power_1"] })]);
        const unchanged = await mocks.pool!.query<{ multiplier: number; expires: number }>(
            "SELECT multiplier, extract(epoch FROM expires_at)::float8 AS expires FROM player_item_bonuses WHERE player_id=$1 AND bonus_type='extraFindChance'", [id],
        );
        expect(unchanged.rows).toEqual(before.rows);
        const chance = await consumePlayerItem(id, "trail_rations");
        expect(chance).toMatchObject({ status: "used", bonus: { durationMinutes: 31.25 } });
        if (typeof chance === "string" || chance.status !== "used") throw new Error("Expected used consumable");
        expect(chance.bonus.multiplier).toBeCloseTo(0.06);
        const stacked = await mocks.pool!.query<{ multiplier: number; expires: number }>(
            "SELECT multiplier, extract(epoch FROM expires_at)::float8 AS expires FROM player_item_bonuses WHERE player_id=$1 AND bonus_type='extraFindChance'", [id],
        );
        expect(stacked.rows[0].multiplier).toBeCloseTo(0.11);
        expect(stacked.rows[0].expires - before.rows[0].expires).toBeCloseTo(31.25 * 60, 2);
        const rarity = await consumePlayerItem(id, "wild_berries");
        if (typeof rarity === "string" || rarity.status !== "used") throw new Error("Expected used consumable");
        expect(rarity.bonus.multiplier).toBeCloseTo(1.06);
        expect(rarity.bonus.durationMinutes).toBe(25);
        const first = await useLootboxBoost(id, boosts.rows[0].id);
        expect(first?.multiplier).toBeCloseTo(1.24);
        expect(first?.duration_minutes).toBe(37.5);
        const second = await useLootboxBoost(id, boosts.rows[1].id);
        expect(second?.multiplier).toBeCloseTo(1.24);
        const active = (await getPlayerItemBonuses(id)).find(bonus => bonus.type === "lootboxFind");
        expect(active?.multiplier).toBeCloseTo(1.24 + 1.24 - 1);
    });

    test("XP consumables calculate from locked current progress, award level-ups, and cannot be double-used", async () => {
        const id = "xp-tomes";
        await mocks.pool!.query("INSERT INTO players (id, data) VALUES ($1, $2::jsonb)", [id, JSON.stringify({
            level: 1, experience: 40, totalExperience: 40,
        })]);
        await mocks.pool!.query(
            "INSERT INTO player_items VALUES ($1, 'current_xp_tome_eternal', 2), ($1, 'required_xp_tome_eternal', 1), ($1, 'flat_xp_tome_common', 1)", [id],
        );
        const required = await consumePlayerItem(id, "required_xp_tome_eternal");
        expect(required).toMatchObject({ status: "xp", experienceAwarded: 18 });
        const first = await consumePlayerItem(id, "current_xp_tome_eternal");
        expect(first).toMatchObject({ status: "xp", experienceAwarded: 29 });
        const second = await consumePlayerItem(id, "current_xp_tome_eternal");
        expect(second).toMatchObject({ status: "xp", experienceAwarded: 43, progression: { currentLevel: 2, skillPointsGained: 1 } });
        const uses = await Promise.all([
            consumePlayerItem(id, "flat_xp_tome_common"), consumePlayerItem(id, "flat_xp_tome_common"),
        ]);
        expect(uses.filter(result => result === "unowned")).toHaveLength(1);
        expect(uses.filter(result => typeof result !== "string" && result.status === "xp")).toHaveLength(1);
        const player = await Player.findById(id);
        expect(player).toMatchObject({ level: 2, experience: 65, skillPoints: 1 });
        expect(player?.toJSON().totalExperience).toBe(155);
    });

    test("XP consumables apply standard XP and vote bonuses to the minimum base reward", async () => {
        const id = "xp-tome-bonuses";
        await mocks.pool!.query("INSERT INTO players (id, data) VALUES ($1, $2::jsonb)", [id, JSON.stringify({
            skills: ["experience_gain_1", "scavenging_experience", "boost_power_1"],
            prestigeExperienceFlat: 3, experienceMultiplier: 2,
        })]);
        await mocks.pool!.query("INSERT INTO player_items VALUES ($1, 'current_xp_tome_common', 1)", [id]);
        await mocks.pool!.query(
            "INSERT INTO player_votes (player_id, boost_multiplier, boost_expires_at) VALUES ($1, 1.5, now() + interval '1 hour')", [id],
        );
        expect(await consumePlayerItem(id, "current_xp_tome_common")).toMatchObject({ status: "xp", experienceAwarded: 42 });
        expect((await Player.findById(id))?.experience).toBe(42);
    });

    test("losing an equipped species removes only that species and stale reward saves conflict", async () => {
        await mocks.pool!.query(`INSERT INTO players (id, data) VALUES
            ('player-multi-loss', '{"name":"Test","prestigeCompanionSlot":true}')`);
        await obtainCompanion("player-multi-loss", "coinling");
        await obtainCompanion("player-multi-loss", "mossprout");
        await equipCompanion("player-multi-loss", "coinling");
        await equipCompanion("player-multi-loss", "mossprout");
        const stale = await Player.findById("player-multi-loss");
        if (!stale) throw new Error("Missing test player");
        stale.assignRandomExperienceAndBalance(() => 0);
        await loseCompanion("player-multi-loss", "coinling");
        await expect(stale.save()).rejects.toBeInstanceOf(PlayerConflictError);
        const current = await Player.findById("player-multi-loss");
        expect(current?.equippedCompanions).toEqual(["mossprout"]);
        expect(current?.equippedCompanion).toBe("mossprout");
    });

    test("reward saves reject stale equipment and retain skill point bonuses per level", async () => {
        await mocks.pool!.query(`INSERT INTO players (id, data) VALUES ('player-reward', '{"name":"Test"}')`);
        await obtainCompanion("player-reward", "runowl");
        const stale = await Player.findById("player-reward");
        if (!stale) throw new Error("Missing test player");
        stale.assignRandomExperienceAndBalance(() => 0);
        await equipCompanion("player-reward", "runowl");
        await expect(stale.save()).rejects.toBeInstanceOf(PlayerConflictError);
        const current = await Player.findById("player-reward");
        if (!current) throw new Error("Missing test player");
        const result = current.addExperience(1000);
        expect(result.skillPointsGained).toBe(result.levelsGained * 2);
        await current.save();
        expect((await Player.findById("player-reward"))?.skillPoints).toBe(result.skillPointsGained);
    });

    test("concurrent equip and final loss never leave an unowned companion equipped", async () => {
        await mocks.pool!.query(`INSERT INTO players (id, data) VALUES ('player-race', '{"name":"Test"}')`);
        for (let i = 0; i < 10; i++) {
            await obtainCompanion("player-race", "coinling");
            await Promise.all([equipCompanion("player-race", "coinling"), loseCompanion("player-race", "coinling")]);
            const player = await Player.findById("player-race");
            expect(player?.companions).toEqual([]);
            expect(player?.equippedCompanion).toBeNull();
        }
    });

    test("only one catcher obtains an encounter, and its circulation is updated atomically", async () => {
        const id = "b9c9b0a7-2342-4c8f-a016-000000000001";
        await createCompanionEncounter(id, "channel", "mossprout");
        await setEncounterMessage(id, "message");
        expect((await getOpenCompanionEncounters()).some(encounter => encounter.id === id)).toBe(true);
        const attempts = await Promise.all(Array.from({ length: 10 }, (_, i) =>
            catchCompanionEncounter(id, "channel", "message", `catcher-${i}`, `Player ${i}`)));
        expect(attempts.filter(result => result === "mossprout")).toHaveLength(1);
        expect(attempts.filter(result => result === null)).toHaveLength(9);
        const inventory = await mocks.pool!.query<{ total: string }>(
            "SELECT sum(quantity)::text AS total FROM player_companions WHERE player_id LIKE 'catcher-%'",
        );
        expect(inventory.rows[0].total).toBe("1");
        const events = await mocks.pool!.query<{ total: string }>(
            "SELECT sum(quantity_change)::text AS total FROM companion_events WHERE player_id LIKE 'catcher-%'",
        );
        expect(events.rows[0].total).toBe("1");
        expect(await expireCompanionEncounter(id)).toBe(false);
    });

    test("expired or mismatched encounter messages cannot be caught", async () => {
        const id = "b9c9b0a7-2342-4c8f-a016-000000000002";
        await createCompanionEncounter(id, "channel", "coinling");
        await setEncounterMessage(id, "message");
        expect(await catchCompanionEncounter(id, "other", "message", "unlucky", "Test")).toBeNull();
        expect(await catchCompanionEncounter(id, "channel", "other", "unlucky", "Test")).toBeNull();
        await mocks.pool!.query("UPDATE companion_encounters SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [id]);
        expect(await catchCompanionEncounter(id, "channel", "message", "unlucky", "Test")).toBeNull();
        expect(await expireCompanionEncounter(id)).toBe(true);
        expect(await expireCompanionEncounter(id)).toBe(false);
        expect(await getPlayerCompanions("unlucky")).toEqual([]);
    });

    test("a failed award rolls back the claim and can be retried", async () => {
        const id = "b9c9b0a7-2342-4c8f-a016-000000000003";
        await createCompanionEncounter(id, "channel", "mossprout");
        await setEncounterMessage(id, "message");
        await mocks.pool!.query("ALTER TABLE players ADD CONSTRAINT test_reject_catcher CHECK (id <> 'blocked-catcher')");
        try {
            await expect(catchCompanionEncounter(id, "channel", "message", "blocked-catcher", "Blocked")).rejects.toThrow();
            expect(await catchCompanionEncounter(id, "channel", "message", "retry-catcher", "Retry")).toBe("mossprout");
            expect(await getPlayerCompanions("retry-catcher")).toEqual([{ key: "mossprout", quantity: 1 }]);
        } finally {
            await mocks.pool!.query("ALTER TABLE players DROP CONSTRAINT test_reject_catcher");
        }
    });

    test("new companions can be caught, equipped, and counted", async () => {
        const id = "b9c9b0a7-2342-4c8f-a016-000000000004";
        await createCompanionEncounter(id, "channel", "chronosage");
        await setEncounterMessage(id, "message");
        expect(await catchCompanionEncounter(id, "channel", "message", "new-companion-player", "Test")).toBe("chronosage");
        expect(await equipCompanion("new-companion-player", "chronosage")).toBe("equipped");
        expect(await getPlayerCompanions("new-companion-player")).toEqual([{ key: "chronosage", quantity: 1 }]);
        expect(await getCompanionCirculation()).toContainEqual({ key: "chronosage", quantity: "1" });
        const player = await Player.findById("new-companion-player");
        expect(player?.equippedCompanion).toBe("chronosage");
    });
});
