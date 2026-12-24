import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import pg from "pg";

const mocks = vi.hoisted(() => ({ pool: null as pg.Pool | null }));
vi.mock("../src/core/database.js", () => ({
    getPool: () => {
        if (!mocks.pool) throw new Error("Test database is not initialized");
        return mocks.pool;
    },
    getCache: () => ({ del: async () => 1 }),
}));

import accountDeletionSql from "../src/migrations/0007_account_deletion.js";
import Player, { PlayerConflictError } from "../src/classes/Player.js";
import { catchCompanionEncounter, createCompanionEncounter, equipCompanion, getCompanionCirculation, initializeCompanionStorage, obtainCompanion, setEncounterMessage } from "../src/game/companions/companionStorage.js";
import { initializeItemStorage } from "../src/game/items/itemStorage.js";
import { openLootbox } from "../src/game/items/lootboxStorage.js";
import { auctionAccount, auctionDetail, bidAuction, claimAuction, createAuction, endAuction, initializeAuctionStorage } from "../src/game/economy/auctionStorage.js";
import { initializeCompanionInstances } from "../src/game/companions/companionInstances.js";
import { initializeAssetHighlights } from "../src/game/players/assetHighlights.js";
import { initializeNotifications } from "../src/game/players/notifications.js";
import { initializeTradeStorage } from "../src/game/economy/tradeStorage.js";

const databaseUrl = process.env.TEST_POSTGRES_URL;
const integration = databaseUrl ? describe : describe.skip;

integration("companion variants with PostgreSQL", () => {
    const schema = `test_companion_variants_${process.pid}_${Date.now()}`;
    let admin: pg.Pool;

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
        await initializeCompanionInstances();
        await mocks.pool.query(accountDeletionSql);
        await initializeTradeStorage();
        await mocks.pool.query(`INSERT INTO players (id, data) VALUES
            ('owner', '{"name":"Owner","balance":1000}'), ('buyer', '{"name":"Buyer","balance":1000}'),
            ('points', '{"name":"Points"}'), ('carry', '{"name":"Carry"}')`);
    });

    afterAll(async () => {
        await mocks.pool?.end();
        if (admin) {
            await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
            await admin.end();
        }
    });

    test("encounters, lootboxes, equipment and auction escrow preserve distinct variants", async () => {
        await obtainCompanion("owner", "mossprout");
        const id = randomUUID();
        await createCompanionEncounter(id, "channel", "mossprout~gold");
        await setEncounterMessage(id, "message");
        expect(await catchCompanionEncounter(id, "channel", "message", "owner", "Owner")).toBe("mossprout~gold");
        const box = await mocks.pool!.query("INSERT INTO player_lootboxes (player_id, rarity) VALUES ('owner', 'Common') RETURNING id::text");
        const rolls = [0.5, 0, 0, 0];
        const opened = await openLootbox("owner", box.rows[0].id, () => {
            const value = rolls.shift();
            if (value === undefined) throw new Error("Unexpected random roll");
            return value;
        });
        expect(opened).toMatchObject({ status: "opened", reward: { type: "companion", key: "mossprout~rainbow" } });
        expect((await Player.findById("owner"))?.companions).toEqual([
            { key: "mossprout", quantity: 1 }, { key: "mossprout~gold", quantity: 1 }, { key: "mossprout~rainbow", quantity: 1 },
        ]);
        expect(await equipCompanion("owner", "mossprout~gold")).toBe("equipped");
        const owner = await Player.findById("owner");
        expect(owner?.profileBonuses.messageRewards.experience.multiplier).toBeCloseTo(1.0625);
        const count = async () => (await getCompanionCirculation()).find(entry => entry.key === "mossprout")?.quantity;
        expect(await count()).toBe("3");
        const listing = await createAuction("owner", { kind: "companion", key: "mossprout~gold", quantity: 1, title: "Gold Mossprout", description: "", price: 100, hours: 2 });
        expect((await auctionDetail(listing.id)).asset.name).toBe("Gold Mossprout");
        expect((await Player.findById("owner"))?.equippedCompanions).toEqual([]);
        expect(await count()).toBe("3");
        await bidAuction(listing.id, "buyer", 100);
        await endAuction(listing.id, "owner");
        expect(await count()).toBe("3");
        const claim = (await auctionAccount("buyer")).claims.find(entry => entry.auction_id === listing.id);
        if (!claim) throw new Error("Missing companion claim");
        await claimAuction(claim.id, "buyer");
        expect((await Player.findById("buyer"))?.companions).toEqual([{ key: "mossprout~gold", quantity: 1 }]);
        expect(await count()).toBe("3");
    });

    test("fractional skill bonuses persist across saves and reject stale progression", async () => {
        await obtainCompanion("points", "runowl~silver");
        await equipCompanion("points", "runowl~silver");
        const stale = await Player.findById("points");
        if (!stale) throw new Error("Missing player");
        for (let i = 0; i < 10; i++) {
            const player = await Player.findById("points");
            if (!player) throw new Error("Missing player");
            const result = player.addExperience(player.xpForNextLevel(player.level) - player.experience);
            expect(result.skillPointsGained).toBe(i === 9 ? 3 : 2);
            await player.save();
            if (i === 0) {
                stale.addExperience(stale.xpForNextLevel(stale.level));
                await expect(stale.save()).rejects.toBeInstanceOf(PlayerConflictError);
            }
        }
        const player = await Player.findById("points");
        expect(player?.skillPoints).toBe(21);
        expect(player?.toJSON().variantSkillPointHundredths).toBe(0);
    });

    test("a stale unrelated save does not erase accumulated variant points", async () => {
        await obtainCompanion("carry", "runowl~silver");
        await equipCompanion("carry", "runowl~silver");
        const stale = await Player.findById("carry");
        const fresh = await Player.findById("carry");
        if (!stale || !fresh) throw new Error("Missing player");
        fresh.addExperience(fresh.xpForNextLevel(fresh.level));
        await fresh.save();
        stale.addBalance(10);
        await stale.save();
        expect((await Player.findById("carry"))?.toJSON().variantSkillPointHundredths).toBe(10);
    });
});
