import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { randomUUID } from "node:crypto";

const databaseUrl = process.env.TRADE_TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)("trade escrow on PostgreSQL", () => {
    let db: typeof import("../src/database.js");
    let trades: typeof import("../src/tradeStorage.js");
    const ids = [`trade-${randomUUID()}-a`, `trade-${randomUUID()}-b`];
    beforeAll(async () => {
        process.env.POSTGRES_URL = databaseUrl;
        process.env.REDIS_URL = process.env.TRADE_TEST_REDIS_URL ?? "redis://127.0.0.1:19865";
        db = await import("../src/database.js");
        trades = await import("../src/tradeStorage.js");
        await db.initDatabase();
        await db.initRedis();
        for (const id of ids) await db.pool.query("INSERT INTO players (id,data) VALUES ($1,$2::jsonb)", [id, JSON.stringify({ name: id, balance: 1000 })]);
        await db.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'wild_berries',8)", [ids[0]]);
        await db.pool.query("INSERT INTO player_lootboxes (player_id,rarity) VALUES ($1,'Rare')", [ids[0]]);
        await db.pool.query("INSERT INTO player_lootbox_boosts (player_id,bonus_type,multiplier,duration_minutes) VALUES ($1,'lootboxFind',2,30)", [ids[0]]);
        const { obtainCompanion } = await import("../src/companionStorage.js");
        await obtainCompanion(ids[0], "sootsqueak");
    });
    afterAll(async () => { if (db) await db.disconnect(); });

    test("reserves assets, resets readiness on edits, completes atomically and preserves companion identity", async () => {
        const id = await trades.createTrade(ids[0], ids[1]);
        await expect(trades.acceptTrade(ids[0], id)).rejects.toThrow("invited player");
        await trades.acceptTrade(ids[1], id);
        const instance = (await db.pool.query("SELECT id::text FROM companion_instances WHERE player_id=$1", [ids[0]])).rows[0].id;
        const { getCompanionCirculation } = await import("../src/companionStorage.js");
        const circulation = (await getCompanionCirculation()).find(entry => entry.key === "sootsqueak")?.quantity;
        const box = (await db.pool.query("SELECT id::text FROM player_lootboxes WHERE player_id=$1", [ids[0]])).rows[0].id;
        const boost = (await db.pool.query("SELECT id::text FROM player_lootbox_boosts WHERE player_id=$1", [ids[0]])).rows[0].id;
        const add = async (input: { kind: "item" | "companion" | "lootbox" | "boost" | "money"; key: string; quantity: number }) =>
            trades.addTradeAsset(ids[0], id, (await trades.getTrade(ids[0], id)).revision, input);
        await add({ kind: "item", key: "wild_berries", quantity: 3 });
        await add({ kind: "money", key: "", quantity: 200 });
        await add({ kind: "companion", key: instance, quantity: 1 });
        expect((await getCompanionCirculation()).find(entry => entry.key === "sootsqueak")?.quantity).toBe(circulation);
        await db.initDatabase();
        expect((await db.pool.query("SELECT trade_asset_id FROM companion_instances WHERE id::text=$1", [instance])).rows[0].trade_asset_id).not.toBeNull();
        await add({ kind: "lootbox", key: box, quantity: 1 });
        await add({ kind: "boost", key: boost, quantity: 1 });
        expect((await db.pool.query("SELECT quantity FROM player_items WHERE player_id=$1 AND item_key='wild_berries'", [ids[0]])).rows[0].quantity).toBe(5);
        expect((await db.pool.query("SELECT data->>'balance' AS balance FROM players WHERE id=$1", [ids[0]])).rows[0].balance).toBe("800");
        let trade = await trades.getTrade(ids[0], id);
        await trades.setTradeReady(ids[0], id, trade.revision);
        await expect(trades.setTradeReady(ids[1], id, trade.revision)).rejects.toThrow("changed");
        trade = await trades.getTrade(ids[1], id);
        await trades.setTradeReady(ids[1], id, trade.revision);
        trade = await trades.getTrade(ids[0], id);
        await trades.confirmTrade(ids[0], id, trade.revision);
        trade = await trades.getTrade(ids[1], id);
        await trades.confirmTrade(ids[1], id, trade.revision);
        expect((await trades.getTrade(ids[0], id)).status).toBe("completed");
        expect((await db.pool.query("SELECT player_id FROM companion_instances WHERE id::text=$1", [instance])).rows[0].player_id).toBe(ids[1]);
        expect((await getCompanionCirculation()).find(entry => entry.key === "sootsqueak")?.quantity).toBe(circulation);
        expect((await db.pool.query("SELECT data->>'balance' AS balance FROM players WHERE id=$1", [ids[1]])).rows[0].balance).toBe("1200");
        expect((await db.pool.query("SELECT count(*)::int AS n FROM player_lootboxes WHERE player_id=$1", [ids[1]])).rows[0].n).toBe(1);
        expect((await db.pool.query("SELECT count(*)::int AS n FROM player_lootbox_boosts WHERE player_id=$1", [ids[1]])).rows[0].n).toBe(1);
        await expect(trades.confirmTrade(ids[1], id, trade.revision)).rejects.toThrow();
    });

    test("cancellation returns escrow to claims when capacity is full", async () => {
        const id = await trades.createTrade(ids[0], ids[1]);
        await trades.acceptTrade(ids[1], id);
        const trade = await trades.getTrade(ids[0], id);
        await trades.addTradeAsset(ids[0], id, trade.revision, { kind: "item", key: "wild_berries", quantity: 2 });
        await db.pool.query("UPDATE player_items SET quantity=10 WHERE player_id=$1 AND item_key='wild_berries'", [ids[0]]);
        await trades.cancelTrade(ids[1], id);
        const claim = (await trades.listTrades(ids[0])).claims[0];
        expect(claim.quantity).toBe(2);
        await expect(trades.claimTradeAsset(ids[0], claim.id)).rejects.toThrow("backpack space");
        await db.pool.query("UPDATE player_items SET quantity=8 WHERE player_id=$1 AND item_key='wild_berries'", [ids[0]]);
        await trades.claimTradeAsset(ids[0], claim.id);
        await expect(trades.claimTradeAsset(ids[0], claim.id)).rejects.toThrow("not found");
    });

    test("expiry returns reserved money", async () => {
        const id = await trades.createTrade(ids[0], ids[1]);
        await trades.acceptTrade(ids[1], id);
        await trades.addTradeAsset(ids[0], id, (await trades.getTrade(ids[0], id)).revision, { kind: "money", key: "", quantity: 50 });
        await db.pool.query("UPDATE trades SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [id]);
        await trades.tickTrades();
        expect((await trades.getTrade(ids[0], id)).status).toBe("expired");
        expect((await db.pool.query("SELECT data->>'balance' AS balance FROM players WHERE id=$1", [ids[0]])).rows[0].balance).toBe("800");
    });

    test("money exceeding the recipient's safe balance remains claimable", async () => {
        await db.pool.query("UPDATE players SET data=jsonb_set(data,'{balance}','9007199254740991'::jsonb) WHERE id=$1", [ids[1]]);
        const id = await trades.createTrade(ids[0], ids[1]);
        await trades.acceptTrade(ids[1], id);
        await trades.addTradeAsset(ids[0], id, (await trades.getTrade(ids[0], id)).revision, { kind: "money", key: "", quantity: 5 });
        await trades.setTradeReady(ids[0], id, (await trades.getTrade(ids[0], id)).revision);
        await trades.setTradeReady(ids[1], id, (await trades.getTrade(ids[1], id)).revision);
        await trades.confirmTrade(ids[0], id, (await trades.getTrade(ids[0], id)).revision);
        await trades.confirmTrade(ids[1], id, (await trades.getTrade(ids[1], id)).revision);
        const claim = (await trades.listTrades(ids[1])).claims.find(asset => asset.trade_id === id);
        expect(claim?.quantity).toBe(5);
        if (!claim) throw new Error("Missing claim");
        await expect(trades.claimTradeAsset(ids[1], claim.id)).rejects.toThrow("balance capacity");
        await db.pool.query("UPDATE players SET data=jsonb_set(data,'{balance}','1000'::jsonb) WHERE id=$1", [ids[1]]);
        await trades.claimTradeAsset(ids[1], claim.id);
        expect((await db.pool.query("SELECT data->>'balance' AS balance FROM players WHERE id=$1", [ids[1]])).rows[0].balance).toBe("1005");
    });

    test("reserves Vote Crates, preserves their bonus through cancellation and completion, and excludes pending rewards", async () => {
        const inserted = await db.pool.query<{ id: string }>(
            "INSERT INTO player_vote_crates (player_id,streak) VALUES ($1,7) RETURNING id::text", [ids[0]]);
        await db.pool.query("INSERT INTO player_vote_crates (player_id,streak,pending_reward) VALUES ($1,2,'{}'::jsonb)", [ids[0]]);
        const key = `vote-${inserted.rows[0].id}`;
        const inventory = await trades.tradeInventory(ids[0]);
        expect(inventory.filter(asset => asset.key.startsWith("vote-")).map(asset => asset.key)).toEqual([key]);
        const first = await trades.createTrade(ids[0], ids[1]);
        const second = await trades.createTrade(ids[0], ids[1]);
        await trades.acceptTrade(ids[1], first);
        await trades.acceptTrade(ids[1], second);
        const result = await Promise.allSettled([
            trades.addTradeAsset(ids[0], first, (await trades.getTrade(ids[0], first)).revision, { kind: "lootbox", key, quantity: 1 }),
            trades.addTradeAsset(ids[0], second, (await trades.getTrade(ids[0], second)).revision, { kind: "lootbox", key, quantity: 1 }),
        ]);
        expect(result.filter(entry => entry.status === "fulfilled")).toHaveLength(1);
        const reserved = result[0].status === "fulfilled" ? first : second;
        const offer = (await trades.getTrade(ids[0], reserved)).assets[0];
        expect(offer.details).toMatchObject({ kind: "vote", streak: 7 });
        await trades.cancelTrade(ids[0], first);
        await trades.cancelTrade(ids[0], second);
        const restored = await db.pool.query<{ id: string; streak: number }>(
            "SELECT id::text,streak FROM player_vote_crates WHERE player_id=$1 AND pending_reward IS NULL", [ids[0]]);
        expect(restored.rows).toHaveLength(1);
        expect(restored.rows[0].streak).toBe(7);
        const id = await trades.createTrade(ids[0], ids[1]);
        await trades.acceptTrade(ids[1], id);
        await trades.addTradeAsset(ids[0], id, (await trades.getTrade(ids[0], id)).revision,
            { kind: "lootbox", key: `vote-${restored.rows[0].id}`, quantity: 1 });
        await trades.setTradeReady(ids[0], id, (await trades.getTrade(ids[0], id)).revision);
        await trades.setTradeReady(ids[1], id, (await trades.getTrade(ids[1], id)).revision);
        await trades.confirmTrade(ids[0], id, (await trades.getTrade(ids[0], id)).revision);
        await trades.confirmTrade(ids[1], id, (await trades.getTrade(ids[1], id)).revision);
        expect((await db.pool.query("SELECT streak FROM player_vote_crates WHERE player_id=$1", [ids[1]])).rows).toEqual([{ streak: 7 }]);
        const pending = await db.pool.query<{ id: string }>("SELECT id::text FROM player_vote_crates WHERE player_id=$1 AND pending_reward IS NOT NULL", [ids[0]]);
        const another = await trades.createTrade(ids[0], ids[1]);
        await trades.acceptTrade(ids[1], another);
        await expect(trades.addTradeAsset(ids[0], another, (await trades.getTrade(ids[0], another)).revision,
            { kind: "lootbox", key: `vote-${pending.rows[0].id}`, quantity: 1 })).rejects.toThrow("pending reward");
        await trades.cancelTrade(ids[0], another);
    });

    test("returns reserved Vote Crates when removed or expired", async () => {
        const crate = await db.pool.query<{ id: string }>(
            "INSERT INTO player_vote_crates (player_id,streak) VALUES ($1,3) RETURNING id::text", [ids[0]]);
        const id = await trades.createTrade(ids[0], ids[1]);
        await trades.acceptTrade(ids[1], id);
        await trades.addTradeAsset(ids[0], id, (await trades.getTrade(ids[0], id)).revision,
            { kind: "lootbox", key: `vote-${crate.rows[0].id}`, quantity: 1 });
        const offer = await trades.getTrade(ids[0], id);
        await trades.removeTradeAsset(ids[0], id, offer.revision, offer.assets[0].id);
        const returned = await db.pool.query<{ id: string }>(
            "SELECT id::text FROM player_vote_crates WHERE player_id=$1 AND streak=3", [ids[0]]);
        await trades.addTradeAsset(ids[0], id, (await trades.getTrade(ids[0], id)).revision,
            { kind: "lootbox", key: `vote-${returned.rows[0].id}`, quantity: 1 });
        await db.pool.query("UPDATE trades SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [id]);
        await trades.tickTrades();
        expect((await db.pool.query("SELECT streak FROM player_vote_crates WHERE player_id=$1 AND streak=3", [ids[0]])).rows).toEqual([{ streak: 3 }]);
    });

    test("offer changes invalidate both ready and confirmation states", async () => {
        const id = await trades.createTrade(ids[0], ids[1]);
        await trades.acceptTrade(ids[1], id);
        let current = await trades.getTrade(ids[0], id);
        await trades.setTradeReady(ids[0], id, current.revision);
        current = await trades.getTrade(ids[1], id);
        await trades.setTradeReady(ids[1], id, current.revision);
        current = await trades.getTrade(ids[0], id);
        await trades.confirmTrade(ids[0], id, current.revision);
        current = await trades.getTrade(ids[1], id);
        await trades.addTradeAsset(ids[1], id, current.revision, { kind: "money", key: "", quantity: 1 });
        const edited = await trades.getTrade(ids[0], id);
        expect([edited.ready_a, edited.ready_b, edited.confirm_a, edited.confirm_b]).toEqual([false, false, false, false]);
        await expect(trades.confirmTrade(ids[1], id, current.revision)).rejects.toThrow("changed");
        await expect(trades.confirmTrade(ids[1], id, edited.revision)).rejects.toThrow("ready");
        await expect(trades.getTrade("stranger", id)).rejects.toThrow("not found");
        await trades.cancelTrade(ids[0], id);
    });

    test("full recipient gets a claim; concurrent stale confirmations cannot settle twice", async () => {
        await db.pool.query("UPDATE player_items SET quantity=10 WHERE player_id=$1 AND item_key='wild_berries'", [ids[1]]);
        const id = await trades.createTrade(ids[0], ids[1]);
        await trades.acceptTrade(ids[1], id);
        let trade = await trades.getTrade(ids[0], id);
        const { getItemCirculation } = await import("../src/itemStorage.js");
        const before = (await getItemCirculation()).get("wild_berries");
        await trades.addTradeAsset(ids[0], id, trade.revision, { kind: "item", key: "wild_berries", quantity: 2 });
        expect((await getItemCirculation()).get("wild_berries")).toBe(before);
        trade = await trades.getTrade(ids[0], id);
        await trades.setTradeReady(ids[0], id, trade.revision);
        trade = await trades.getTrade(ids[1], id);
        await trades.setTradeReady(ids[1], id, trade.revision);
        trade = await trades.getTrade(ids[0], id);
        const attempts = await Promise.allSettled([
            trades.confirmTrade(ids[0], id, trade.revision), trades.confirmTrade(ids[1], id, trade.revision),
        ]);
        expect(attempts.filter(result => result.status === "fulfilled")).toHaveLength(1);
        trade = await trades.getTrade(ids[0], id);
        await trades.confirmTrade(trade.confirm_a ? ids[1] : ids[0], id, trade.revision);
        expect((await getItemCirculation()).get("wild_berries")).toBe(before);
        const claim = (await trades.listTrades(ids[1])).claims.find(asset => asset.trade_id === id);
        expect(claim?.quantity).toBe(2);
        if (!claim) throw new Error("Missing claim");
        await expect(trades.claimTradeAsset(ids[0], claim.id)).rejects.toThrow("not found");
        await db.pool.query("UPDATE player_items SET quantity=8 WHERE player_id=$1 AND item_key='wild_berries'", [ids[1]]);
        await trades.claimTradeAsset(ids[1], claim.id);
    });

    test("blocks double reservation, team companions and ineligible lootboxes", async () => {
        const first = await trades.createTrade(ids[0], ids[1]);
        const second = await trades.createTrade(ids[0], ids[1]);
        await trades.acceptTrade(ids[1], first);
        await trades.acceptTrade(ids[1], second);
        const revisionA = (await trades.getTrade(ids[0], first)).revision;
        const revisionB = (await trades.getTrade(ids[0], second)).revision;
        const reservations = await Promise.allSettled([
            trades.addTradeAsset(ids[0], first, revisionA, { kind: "item", key: "wild_berries", quantity: 6 }),
            trades.addTradeAsset(ids[0], second, revisionB, { kind: "item", key: "wild_berries", quantity: 6 }),
        ]);
        expect(reservations.filter(result => result.status === "fulfilled")).toHaveLength(1);
        const { changeCompanionTeam } = await import("../src/teamStorage.js");
        const instance = (await db.pool.query("SELECT id::text FROM companion_instances WHERE player_id=$1", [ids[1]])).rows[0].id;
        expect(await changeCompanionTeam(ids[1], { action: "add", key: "sootsqueak", instanceId: instance })).toBe("added");
        await expect(trades.addTradeAsset(ids[1], first, (await trades.getTrade(ids[1], first)).revision,
            { kind: "companion", key: instance, quantity: 1 })).rejects.toThrow("team");
        await expect(trades.addTradeAsset(ids[1], first, (await trades.getTrade(ids[1], first)).revision,
            { kind: "lootbox", key: "vote-0", quantity: 1 })).rejects.toThrow("valid asset");
        await db.pool.query("UPDATE player_lootboxes SET pending_reward='{}'::jsonb WHERE player_id=$1", [ids[1]]);
        const box = (await db.pool.query("SELECT id::text FROM player_lootboxes WHERE player_id=$1", [ids[1]])).rows[0].id;
        await expect(trades.addTradeAsset(ids[1], first, (await trades.getTrade(ids[1], first)).revision,
            { kind: "lootbox", key: box, quantity: 1 })).rejects.toThrow("pending reward");
        await trades.cancelTrade(ids[0], first);
        await trades.cancelTrade(ids[0], second);
    });
});
