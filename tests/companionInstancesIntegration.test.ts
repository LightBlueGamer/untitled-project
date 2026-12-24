import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";

const mocks = vi.hoisted(() => ({ pool: null as pg.Pool | null }));
vi.mock("../src/core/database.js", () => ({
    getPool: () => {
        if (!mocks.pool) throw new Error("Test database is not initialized");
        return mocks.pool;
    },
    getCache: () => ({ del: async () => 1 }),
}));

import accountDeletionSql from "../src/migrations/0007_account_deletion.js";
import { initializeCompanionStorage, obtainCompanion, loseCompanion, equipCompanion, unequipCompanion, createCompanionEncounter, setEncounterMessage, catchCompanionEncounter } from "../src/game/companions/companionStorage.js";
import { getCompanionCollectionGroups, getCompanionInstances, getProfileCompanionInstances, initializeCompanionInstances, markCompanionInstancesSeen, renameCompanionInstance } from "../src/game/companions/companionInstances.js";
import { initializeTradeStorage } from "../src/game/economy/tradeStorage.js";
import { getBase, initializeBaseStorage } from "../src/game/base/baseStorage.js";
import { auctionAccount, auctionDetail, bidAuction, claimAuction, createAuction, endAuction, initializeAuctionStorage } from "../src/game/economy/auctionStorage.js";
import { changeCompanionTeam } from "../src/game/companions/teamStorage.js";
import { initializeItemStorage } from "../src/game/items/itemStorage.js";
import { openLootbox } from "../src/game/items/lootboxStorage.js";
import Player from "../src/classes/Player.js";
import { initializeAssetHighlights } from "../src/game/players/assetHighlights.js";
import { initializeNotifications } from "../src/game/players/notifications.js";

const databaseUrl = process.env.TEST_POSTGRES_URL;
describe.skipIf(!databaseUrl)("individual companion migration", () => {
    const schema = `test_instances_${process.pid}_${Date.now()}`;
    let admin: pg.Pool;
    let activeAuction: string;
    let pendingClaim: string;

    beforeAll(async () => {
        admin = new pg.Pool({ connectionString: databaseUrl });
        await admin.query(`CREATE SCHEMA ${schema}`);
        mocks.pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
        await mocks.pool.query("CREATE TABLE players (id TEXT PRIMARY KEY, data JSONB NOT NULL)");
        await initializeAssetHighlights();
        await initializeNotifications();
        await initializeCompanionStorage();
        await initializeItemStorage();
        await initializeAuctionStorage();
        await mocks.pool.query(`INSERT INTO players (id,data) VALUES
            ('owner','{"name":"Owner","balance":1000}'), ('buyer','{"name":"Buyer","balance":1000}')`);
        await mocks.pool.query(`INSERT INTO player_companions (player_id,companion_key,quantity) VALUES
            ('owner','mossprout',3), ('owner','mossprout~gold',1), ('owner','retired',1)`);
        await mocks.pool.query(
            "INSERT INTO player_companion_teams (player_id,members) VALUES ('owner',ARRAY['mossprout','mossprout','mossprout~gold','retired'])",
        );
        const auctions = await mocks.pool.query<{ id: string }>(`
            INSERT INTO auctions (seller_id,asset,title,description,starting_price,daily_fee,ends_at,next_fee_at,status)
            VALUES
              ('owner','{"kind":"companion","key":"coinling","name":"Coinling","quantity":2}','Active','',100,10,now()+interval '1 day',now()+interval '1 day','active'),
              ('owner','{"kind":"companion","key":"sparkit","name":"Sparkit","quantity":1}','Claim','',100,10,now(),now(),'ended')
            RETURNING id::text
        `);
        activeAuction = auctions.rows[0].id;
        const claim = await mocks.pool.query<{ id: string }>(
            `INSERT INTO auction_claims (auction_id,player_id,asset)
             VALUES ($1,'buyer','{"kind":"companion","key":"sparkit","name":"Sparkit","quantity":1}') RETURNING id::text`,
            [auctions.rows[1].id],
        );
        pendingClaim = claim.rows[0].id;
    });

    afterAll(async () => {
        await mocks.pool?.end();
        if (admin) {
            await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
            await admin.end();
        }
    });

    test("migrates inventory, distinct team slots and escrow once, even on concurrent initialization", async () => {
        await Promise.all([initializeCompanionInstances(), initializeCompanionInstances()]);
        await mocks.pool!.query(accountDeletionSql);
        const inventory = await getCompanionInstances("owner");
        expect((await mocks.pool!.query("SELECT count(*)::int AS count FROM companion_instances WHERE is_new")).rows[0].count).toBe(0);
        expect(inventory).toHaveLength(5);
        expect(new Set(inventory.map(copy => copy.id)).size).toBe(5);
        for (const copy of inventory) {
            expect(["M", "F"]).toContain(copy.gender);
            expect(Object.values(copy.potential).every(value => Number.isInteger(value) && value >= 1 && value <= 31)).toBe(true);
        }
        const team = await mocks.pool!.query<{ id: string; key: string }>(`
            SELECT i.id::text, i.companion_key AS key FROM companion_team_instances t
            JOIN companion_instances i ON i.id=t.instance_id WHERE t.player_id='owner' ORDER BY t.slot
        `);
        expect(team.rows.map(row => row.key)).toEqual(["mossprout", "mossprout", "mossprout~gold", "retired"]);
        expect(new Set(team.rows.map(row => row.id)).size).toBe(4);
        const listing = await auctionDetail(activeAuction);
        expect(listing.asset.details?.companions).toHaveLength(2);
        const account = await auctionAccount("buyer");
        expect(account.claims[0].asset.details?.companions).toHaveLength(1);
        const before = await mocks.pool!.query("SELECT * FROM companion_instances ORDER BY id");
        await initializeCompanionInstances();
        expect((await mocks.pool!.query("SELECT * FROM companion_instances ORDER BY id")).rows).toEqual(before.rows);
    });

    test("preserves individual IDs and traits when old escrow is claimed", async () => {
        const pending = (await auctionAccount("buyer")).claims.find(claim => claim.id === pendingClaim);
        if (!pending) throw new Error("Missing pending claim");
        const pendingCopies = pending.asset.details?.companions;
        await claimAuction(pendingClaim, "buyer");
        expect(await getCompanionInstances("buyer")).toEqual(pendingCopies);
        const copies = (await auctionDetail(activeAuction)).asset.details?.companions;
        await bidAuction(activeAuction, "buyer", 100);
        await endAuction(activeAuction, "owner");
        const claim = (await auctionAccount("buyer")).claims.find(entry => entry.auction_id === activeAuction);
        if (!claim || !Array.isArray(copies)) throw new Error("Missing migrated auction claim");
        await claimAuction(claim.id, "buyer");
        const buyer = await getCompanionInstances("buyer");
        expect(buyer.filter(copy => copy.key === "coinling")).toEqual(copies);
    });

    test("upgrades existing individual records without rerolling traits and persists owner-only renames", async () => {
        const before = await getCompanionInstances("owner");
        await mocks.pool!.query("ALTER TABLE companion_instances DROP COLUMN nickname");
        await initializeCompanionInstances();
        expect(await getCompanionInstances("owner")).toEqual(before);
        expect(await renameCompanionInstance("buyer", before[0].id, "Stolen")).toBe(false);
        expect(await renameCompanionInstance("owner", before[0].id, "Sprout")).toBe(true);
        await initializeCompanionInstances();
        expect((await getCompanionInstances("owner"))[0]).toEqual({ ...before[0], nickname: "Sprout" });
        expect(await renameCompanionInstance("owner", before[0].id, null)).toBe(true);
        expect(await getCompanionInstances("owner")).toEqual(before);
    });

    test("new acquisition paths create copies and auctioning a chosen copy preserves its traits", async () => {
        await obtainCompanion("owner", "coinling");
        const encounter = randomUUID();
        await createCompanionEncounter(encounter, "channel", "coinling");
        await setEncounterMessage(encounter, "message");
        await catchCompanionEncounter(encounter, "channel", "message", "owner", "Owner");
        const box = await mocks.pool!.query<{ id: string }>(
            `INSERT INTO player_lootboxes (player_id,rarity,pending_reward)
             VALUES ('owner','Common','{"type":"companion","key":"coinling"}') RETURNING id::text`,
        );
        await openLootbox("owner", box.rows[0].id);
        const copies = (await getCompanionInstances("owner")).filter(copy => copy.key === "coinling");
        expect(copies).toHaveLength(3);
        expect(new Set(copies.map(copy => copy.id)).size).toBe(3);
        await mocks.pool!.query("UPDATE companion_instances SET is_new=FALSE WHERE id=$1", [copies[1].id]);
        expect(await renameCompanionInstance("owner", copies[1].id, "Lucky")).toBe(true);
        copies[1] = (await getCompanionInstances("owner")).find(copy => copy.id === copies[1].id)!;
        expect(copies[1].nickname).toBe("Lucky");
        expect(await changeCompanionTeam("owner", { action: "add", key: "coinling", instanceId: copies[0].id })).toBe("added");
        const listing = { kind: "companion" as const, key: "coinling", quantity: 1, title: "Coinling", description: "", price: 100, hours: 2 };
        await expect(createAuction("owner", { ...listing, instanceId: copies[0].id })).rejects.toThrow("unavailable");
        const auction = await createAuction("owner", { ...listing, instanceId: copies[1].id });
        expect(await renameCompanionInstance("owner", copies[1].id, "Changed")).toBe(false);
        expect((await auctionDetail(auction.id)).asset.details?.companions).toEqual([copies[1]]);
        await bidAuction(auction.id, "buyer", 100);
        await endAuction(auction.id, "owner");
        const claim = (await auctionAccount("buyer")).claims.find(entry => entry.auction_id === auction.id);
        if (!claim) throw new Error("Missing new auction claim");
        await claimAuction(claim.id, "buyer");
        expect((await mocks.pool!.query("SELECT is_new FROM companion_instances WHERE id=$1", [copies[1].id])).rows[0].is_new).toBe(true);
        expect((await getCompanionInstances("buyer")).find(copy => copy.id === copies[1].id)).toEqual(copies[1]);
        expect(await renameCompanionInstance("owner", copies[1].id, "Changed")).toBe(false);
        expect((await getCompanionInstances("owner")).find(copy => copy.id === copies[0].id)).toEqual(copies[0]);
        await loseCompanion("owner", "coinling");
        expect((await getCompanionInstances("owner")).filter(copy => copy.key === "coinling")).toEqual([copies[0]]);
    });

    test("rolls back migration on an inconsistent legacy team and can retry after correction", async () => {
        const brokenSchema = `${schema}_broken`;
        await admin.query(`CREATE SCHEMA ${brokenSchema}`);
        const originalPool = mocks.pool;
        const brokenPool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${brokenSchema}` });
        mocks.pool = brokenPool;
        try {
            await brokenPool.query("CREATE TABLE players (id TEXT PRIMARY KEY, data JSONB NOT NULL)");
            await initializeCompanionStorage();
            await initializeAuctionStorage();
            await brokenPool.query(`INSERT INTO players (id,data) VALUES ('broken','{}');
                INSERT INTO player_companions (player_id,companion_key,quantity) VALUES ('broken','mossprout',1);
                INSERT INTO player_companion_teams (player_id,members) VALUES ('broken',ARRAY['mossprout','mossprout'])`);
            await expect(initializeCompanionInstances()).rejects.toThrow("missing mossprout");
            const tables = await brokenPool.query<{ instances: string | null }>("SELECT to_regclass('companion_instances')::text AS instances");
            expect(tables.rows[0].instances).toBeNull();
            await brokenPool.query("UPDATE player_companion_teams SET members=ARRAY['mossprout'] WHERE player_id='broken'");
            await brokenPool.query("INSERT INTO player_companions (player_id,companion_key,quantity) VALUES ('broken','coinling',501)");
            await initializeCompanionInstances();
            expect(await getCompanionInstances("broken")).toHaveLength(502);
        } finally {
            mocks.pool = originalPool;
            await brokenPool.end();
            await admin.query(`DROP SCHEMA ${brokenSchema} CASCADE`);
        }
    });

    test("rolls back an encounter if trait generation fails", async () => {
        const encounter = randomUUID();
        await createCompanionEncounter(encounter, "channel", "mossprout");
        await setEncounterMessage(encounter, "failed-message");
        const before = await getCompanionInstances("owner");
        const random = vi.spyOn(Math, "random").mockImplementation(() => { throw new Error("random failed"); });
        try {
            await expect(catchCompanionEncounter(encounter, "channel", "failed-message", "owner", "Owner"))
                .rejects.toThrow("random failed");
        } finally {
            random.mockRestore();
        }
        expect(await getCompanionInstances("owner")).toEqual(before);
        expect(await catchCompanionEncounter(encounter, "channel", "failed-message", "owner", "Owner")).toBe("mossprout");
        expect(await getCompanionInstances("owner")).toHaveLength(before.length + 1);
    });

    test("tracks new catches and base hatchlings, acknowledges exact owned copies, and preserves markers through migration", async () => {
        await initializeTradeStorage();
        await initializeBaseStorage();
        await mocks.pool!.query("INSERT INTO players (id,data) VALUES ('notifications','{}'),('notification-other','{}')");
        await obtainCompanion("notifications", "mossprout");
        await obtainCompanion("notification-other", "mossprout");
        await mocks.pool!.query(`INSERT INTO base_eggs (player_id,companion_key,gender,hp,dmg,def,spd,crit,ready_at)
            VALUES ('notifications','mossprout','F',1,2,3,4,5,clock_timestamp()-interval '1 minute')`);
        await getBase("notifications");
        const copies = await getProfileCompanionInstances("notifications", true);
        expect(copies).toHaveLength(2);
        expect(copies.every(copy => copy.isNew)).toBe(true);
        expect(copies.filter(copy => copy.inBase)).toHaveLength(1);
        expect(await getCompanionCollectionGroups("notifications")).toEqual([
            { key: "mossprout", quantity: 2, baseQuantity: 1, newCount: 2 },
        ]);
        const other = (await getCompanionInstances("notification-other"))[0];
        await obtainCompanion("notifications", "mossprout");
        const seen = await markCompanionInstancesSeen("notifications", [...copies.map(copy => copy.id), other.id]);
        expect(seen.sort()).toEqual(copies.map(copy => copy.id).sort());
        await initializeCompanionInstances();
        expect((await getCompanionCollectionGroups("notifications"))[0].newCount).toBe(1);
        expect((await getCompanionCollectionGroups("notification-other"))[0].newCount).toBe(1);
        expect((await getProfileCompanionInstances("notifications")).some(copy => "isNew" in copy || "inBase" in copy)).toBe(false);
    });

    test("highlights only the selected equipped copy and preserves selection through stale saves and transfers", async () => {
        await mocks.pool!.query(`INSERT INTO players (id,data) VALUES ('equipment','{"name":"Equipment"}')`);
        await obtainCompanion("equipment", "mossprout");
        await obtainCompanion("equipment", "mossprout");
        const copies = await getCompanionInstances("equipment");
        const stale = await Player.findById("equipment");
        if (!stale) throw new Error("Missing equipment player");
        expect(await equipCompanion("equipment", "mossprout")).toBe("equipped");
        expect((await getProfileCompanionInstances("equipment")).filter(copy => copy.equipped).map(copy => copy.id)).toEqual([copies[0].id]);
        expect(await equipCompanion("equipment", "mossprout", undefined, copies[1].id)).toBe("equipped");
        expect((await mocks.pool!.query("SELECT data->'equippedCompanionInstances' AS mapping FROM players WHERE id='equipment'")).rows)
            .toEqual([{ mapping: { mossprout: copies[1].id } }]);
        expect((await getProfileCompanionInstances("equipment")).filter(copy => copy.equipped).map(copy => copy.id)).toEqual([copies[1].id]);
        stale.addBalance(10);
        await stale.save();
        expect((await getProfileCompanionInstances("equipment")).filter(copy => copy.equipped).map(copy => copy.id)).toEqual([copies[1].id]);
        expect(await unequipCompanion("equipment", "mossprout", copies[0].id)).toBe("stale");
        expect(await changeCompanionTeam("equipment", { action: "add", key: "mossprout", instanceId: copies[1].id })).toBe("added");
        expect((await getProfileCompanionInstances("equipment")).find(copy => copy.id === copies[1].id)).toMatchObject({ equipped: true, teamSlot: 1 });
        expect(await equipCompanion("equipment", "mossprout", undefined, "999999999")).toBe("unowned");
        expect(await unequipCompanion("equipment", "mossprout", copies[1].id)).toBe("unequipped");
        expect((await getProfileCompanionInstances("equipment")).some(copy => copy.equipped)).toBe(false);
    });
});
