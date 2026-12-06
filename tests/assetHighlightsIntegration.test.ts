import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";

const databaseUrl = process.env.BASE_TEST_DATABASE_URL;
test.skipIf(!databaseUrl)("highlights track acquisitions and ownership across variants and escrow", async () => {
    process.env.POSTGRES_URL = databaseUrl;
    process.env.REDIS_URL = process.env.TRADE_TEST_REDIS_URL ?? "redis://127.0.0.1:19865";
    const db = await import("../src/core/database.js");
    const highlights = await import("../src/game/players/assetHighlights.js");
    const trades = await import("../src/game/economy/tradeStorage.js");
    const auctions = await import("../src/game/economy/auctionStorage.js");
    const companions = await import("../src/game/companions/companionStorage.js");
    const { default: Player } = await import("../src/classes/Player.js");
    vi.spyOn(Player, "invalidate").mockResolvedValue();
    const users = [`highlight-${randomUUID()}-a`, `highlight-${randomUUID()}-b`];
    try {
        await db.initDatabase();
        for (const id of users) await db.pool.query("INSERT INTO players (id,data) VALUES ($1,$2)", [id, JSON.stringify({ name: id, balance: 10000 })]);
        await db.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'wild_berries',3),($2,'wild_berries',3)", users);
        await db.pool.query("INSERT INTO base_items (player_id,item_key,quantity) VALUES ($1,'wild_berries',1)", [users[0]]);
        expect(await highlights.getAssetHighlights("item", "wild_berries")).toMatchObject({
            recent: null, top: { id: users[0], quantity: "4" },
        });

        const trade = await trades.createTrade(users[0], users[1]);
        await trades.acceptTrade(users[1], trade);
        await trades.addTradeAsset(users[0], trade, (await trades.getTrade(users[0], trade)).revision,
            { kind: "item", key: "wild_berries", quantity: 3 });
        expect((await highlights.getAssetHighlights("item", "wild_berries")).top).toMatchObject({ id: users[0], quantity: "4" });
        await trades.cancelTrade(users[0], trade);
        expect((await highlights.getAssetHighlights("item", "wild_berries")).recent).toBeNull();

        const completed = await trades.createTrade(users[0], users[1]);
        await trades.acceptTrade(users[1], completed);
        await trades.addTradeAsset(users[0], completed, (await trades.getTrade(users[0], completed)).revision,
            { kind: "item", key: "wild_berries", quantity: 3 });
        await trades.setTradeReady(users[0], completed, (await trades.getTrade(users[0], completed)).revision);
        await trades.setTradeReady(users[1], completed, (await trades.getTrade(users[1], completed)).revision);
        await trades.confirmTrade(users[0], completed, (await trades.getTrade(users[0], completed)).revision);
        await trades.confirmTrade(users[1], completed, (await trades.getTrade(users[1], completed)).revision);
        expect(await highlights.getAssetHighlights("item", "wild_berries")).toMatchObject({
            recent: { id: users[1] }, top: { id: users[1], quantity: "6" },
        });

        const listing = await auctions.createAuction(users[1], { kind: "item", key: "wild_berries", quantity: 2, title: "Test", description: "", price: 100, hours: 2 });
        expect((await highlights.getAssetHighlights("item", "wild_berries")).top).toMatchObject({ id: users[1], quantity: "6" });
        await auctions.bidAuction(listing.id, users[0], 100);
        await auctions.endAuction(listing.id, users[1]);
        expect(await highlights.getAssetHighlights("item", "wild_berries")).toMatchObject({
            recent: { id: users[0] }, top: { id: users[1], quantity: "4" },
        });
        const claim = (await auctions.auctionAccount(users[0])).claims.find(row => row.auction_id === listing.id)!;
        await auctions.claimAuction(claim.id, users[0]);
        expect((await highlights.getAssetHighlights("item", "wild_berries")).recent?.id).toBe(users[0]);
        await db.pool.query("DELETE FROM player_items WHERE player_id=$1 AND item_key='wild_berries'", [users[0]]);
        await db.pool.query("DELETE FROM base_items WHERE player_id=$1 AND item_key='wild_berries'", [users[0]]);
        expect((await highlights.getAssetHighlights("item", "wild_berries")).recent?.id).toBe(users[0]);

        await companions.obtainCompanion(users[0], "mossprout");
        await companions.obtainCompanion(users[0], "mossprout~gold");
        await companions.obtainCompanion(users[1], "mossprout~silver");
        await db.pool.query("UPDATE companion_instances SET base_player_id=player_id,player_id=NULL WHERE player_id=$1 AND companion_key='mossprout~gold'", [users[0]]);
        const normal = await highlights.getAssetHighlights("companion", "mossprout");
        expect(normal).toMatchObject({ recent: { id: users[1] }, top: { id: users[0], quantity: "2" } });
        expect(await highlights.getAssetHighlights("companion", "mossprout~gold")).toEqual(normal);

        const client = await db.pool.connect();
        try {
            await client.query("BEGIN");
            await highlights.recordAssetAcquisition(client, "item", "wild_berries", users[1]);
            await client.query("ROLLBACK");
        } finally { client.release(); }
        expect((await highlights.getAssetHighlights("item", "wild_berries")).recent?.id).toBe(users[0]);
        expect((await highlights.getAssetHighlights("item", "small_pouch")).top?.quantity).toBe("1");
    } finally {
        vi.restoreAllMocks();
        await db.pool.end();
    }
}, 30000);
