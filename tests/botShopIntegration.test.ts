import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { randomUUID } from "node:crypto";
import express from "express";

const databaseUrl = process.env.BOT_SHOP_TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)("Bot Shop PostgreSQL transactions", () => {
    let db: typeof import("../src/core/database.js");
    let shop: typeof import("../src/game/economy/botShop.js");
    const ids = ["one", "two"].map(role => `shop-test-${randomUUID()}-${role}`);
    beforeAll(async () => {
        process.env.POSTGRES_URL = databaseUrl;
        process.env.REDIS_URL = "redis://127.0.0.1:1";
        db = await import("../src/core/database.js");
        shop = await import("../src/game/economy/botShop.js");
        await db.initDatabase();
        for (const id of ids) await db.pool.query("INSERT INTO players (id,data) VALUES ($1,$2::jsonb)", [id, JSON.stringify({ name: id, balance: 10000 })]);
    });
    afterAll(async () => { await db.pool.end(); });

    test("website and command scavenging share the same cooldown in both directions", async () => {
        const { scavengeForPlayer } = await import("../src/game/items/itemStorage.js");
        const { default: Player } = await import("../src/classes/Player.js");
        const auth = await import("../src/web/auth.js");
        const { default: router } = await import("../src/api/routes/items.js");
        const id = `web-scavenge-${randomUUID()}`;
        const session = vi.spyOn(auth, "loadSession").mockResolvedValue({ id, username: "test", displayName: "test" });
        const invalidate = vi.spyOn(Player, "invalidate").mockResolvedValue();
        const app = express();
        app.use("/api/items", router);
        const server = app.listen(0, "127.0.0.1");
        await new Promise<void>(resolve => server.once("listening", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing test server address");
        const url = `http://127.0.0.1:${address.port}/api/items/scavenge`;
        const post = () => fetch(url, { method: "POST",
            headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" }, body: "{}" });
        try {
            await db.pool.query("INSERT INTO players (id,data) VALUES ($1,$2::jsonb)", [id, JSON.stringify({ name: id })]);
            const command = await scavengeForPlayer(id, () => 0);
            if (command.status !== "found") throw new Error("Expected command find");
            expect(await (await fetch(url)).json()).toEqual({ nextScavengeAt: command.nextScavengeAt, serverTime: expect.any(Number) });
            expect(await (await post()).json()).toMatchObject({ status: "cooldown", nextScavengeAt: command.nextScavengeAt });
            await db.pool.query("UPDATE player_scavenge_state SET next_scavenge_at=NULL WHERE player_id=$1", [id]);
            const website = await (await post()).json();
            expect(website.status).toBe("found");
            expect(await scavengeForPlayer(id, () => 0)).toMatchObject({ status: "cooldown", nextScavengeAt: website.nextScavengeAt });
        } finally {
            session.mockRestore();
            invalidate.mockRestore();
            await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
    });

    test("decays recent drops, records concurrent finds once each, and rolls back failed finds", async () => {
        const { getRecentScavengeScores, scavengeForPlayer } = await import("../src/game/items/itemStorage.js");
        const { default: Player } = await import("../src/classes/Player.js");
        const invalidate = vi.spyOn(Player, "invalidate").mockResolvedValue();
        const hunters = ["one", "two"].map(role => `recent-drops-${randomUUID()}-${role}`);
        try {
            for (const id of hunters) {
                await db.pool.query("INSERT INTO players (id,data) VALUES ($1,$2::jsonb)", [id, JSON.stringify({ name: id })]);
            }
            await db.pool.query(`INSERT INTO item_recent_scavenge_scores (item_key,score,updated_at)
                VALUES ('wild_berries',100,clock_timestamp()-interval '7 days')
                ON CONFLICT (item_key) DO UPDATE SET score=EXCLUDED.score, updated_at=EXCLUDED.updated_at`);
            expect((await getRecentScavengeScores()).get("wild_berries")).toBeCloseTo(50, 2);
            await db.pool.query(`INSERT INTO player_item_bonuses (player_id,bonus_type,multiplier,expires_at)
                VALUES ($1,'extraFindChance',0.5,now()+interval '1 hour')`, [hunters[0]]);
            const results = await Promise.all(hunters.map(id => scavengeForPlayer(id, () => 0)));
            expect(results).toMatchObject([
                { status: "found", finds: [{ key: "wild_berries", quantity: 2 }] },
                { status: "found", finds: [{ key: "wild_berries", quantity: 1 }] },
            ]);
            expect((await getRecentScavengeScores()).get("wild_berries")).toBeCloseTo(52, 2);
            expect(await scavengeForPlayer(hunters[0], () => 0)).toMatchObject({ status: "cooldown" });
            await db.pool.query("UPDATE player_scavenge_state SET next_scavenge_at=NULL WHERE player_id=$1", [hunters[0]]);
            const failSave = vi.spyOn(Player.prototype, "save").mockRejectedValueOnce(new Error("save failed"));
            await expect(scavengeForPlayer(hunters[0], () => 0)).rejects.toThrow("save failed");
            failSave.mockRestore();
            expect((await getRecentScavengeScores()).get("wild_berries")).toBeCloseTo(52, 2);
        } finally {
            invalidate.mockRestore();
            await db.pool.query("DELETE FROM item_recent_scavenge_scores WHERE item_key='wild_berries'");
        }
    });

    test("processes independently rolled protected and auto-sold finds in one transaction", async () => {
        const { scavengeForPlayer, setAutoSellSetting, setSaleProtection, getItemCirculation, getRecentScavengeScores } =
            await import("../src/game/items/itemStorage.js");
        const { itemPrices } = await import("../src/game/items/itemPricing.js");
        const { default: Player } = await import("../src/classes/Player.js");
        const invalidate = vi.spyOn(Player, "invalidate").mockResolvedValue();
        const id = `multi-find-${randomUUID()}`;
        try {
            await db.pool.query("INSERT INTO players (id,data) VALUES ($1,$2::jsonb)",
                [id, JSON.stringify({ name: id, balance: 100, skills: ["auto_sell"], prestige: 0 })]);
            await db.pool.query(`INSERT INTO player_item_bonuses (player_id,bonus_type,multiplier,expires_at)
                VALUES ($1,'extraFindChance',1,now()+interval '1 hour')`, [id]);
            await setAutoSellSetting(id, true);
            await setSaleProtection(id, "item", "wild_berries", true);
            const before = await getItemCirculation();
            const beforeScores = await getRecentScavengeScores();
            const random = vi.fn().mockReturnValueOnce(0).mockReturnValueOnce(0.9);
            const result = await scavengeForPlayer(id, random);
            if (result.status !== "found") throw new Error("Expected find");
            expect(result.finds).toHaveLength(2);
            const [protectedFind, sold] = result.finds;
            expect(protectedFind).toMatchObject({ key: "wild_berries", quantity: 1, autoSale: { status: "protected" } });
            expect(sold.key).not.toBe(protectedFind.key);
            expect(sold.autoSale?.status).toBe("sold");
            if (sold.autoSale?.status !== "sold") throw new Error("Expected sale");
            const saleCounts = new Map(before);
            saleCounts.set(sold.key, (BigInt(before.get(sold.key) ?? "0") + 1n).toString());
            expect(sold.autoSale.proceeds).toBe(itemPrices(saleCounts).get(sold.key));
            const inventory = await db.pool.query("SELECT item_key,quantity FROM player_items WHERE player_id=$1", [id]);
            expect(inventory.rows).toEqual([{ item_key: "wild_berries", quantity: 1 }]);
            const scores = await getRecentScavengeScores();
            for (const find of result.finds) expect(scores.get(find.key)).toBeCloseTo((beforeScores.get(find.key) ?? 0) + 1, 2);
            expect((await db.pool.query("SELECT (data->>'balance')::int AS balance FROM players WHERE id=$1", [id])).rows[0].balance)
                .toBe(100 + sold.autoSale.proceeds);
            await db.pool.query("UPDATE player_scavenge_state SET next_scavenge_at=NULL WHERE player_id=$1", [id]);
            const failSave = vi.spyOn(Player.prototype, "save").mockRejectedValueOnce(new Error("save failed"));
            const repeat = vi.fn().mockReturnValueOnce(0).mockReturnValueOnce(0.9);
            await expect(scavengeForPlayer(id, repeat)).rejects.toThrow("save failed");
            failSave.mockRestore();
            expect((await db.pool.query("SELECT item_key,quantity FROM player_items WHERE player_id=$1", [id])).rows).toEqual(inventory.rows);
            expect((await db.pool.query("SELECT (data->>'balance')::int AS balance FROM players WHERE id=$1", [id])).rows[0].balance)
                .toBe(100 + sold.autoSale.proceeds);
            const rolledBackScores = await getRecentScavengeScores();
            for (const find of result.finds) expect(rolledBackScores.get(find.key)).toBeCloseTo(scores.get(find.key)!, 2);
        } finally {
            invalidate.mockRestore();
        }
    });

    test("generates a persistent nonempty stock and excludes backpacks", async () => {
        const first = await shop.getBotShop();
        const second = await shop.getBotShop();
        expect(first.items.length).toBeGreaterThan(0);
        expect(first.items.every(item => item.quantity > 0 && item.category !== "Backpack")).toBe(true);
        expect(second).toEqual(first);
    });

    test("excludes backpacks from circulation everywhere without affecting other item counts", async () => {
        const { getItemCirculation } = await import("../src/game/items/itemStorage.js");
        const { itemPrices } = await import("../src/game/items/itemPricing.js");
        const client = await db.pool.connect();
        try {
            await client.query("BEGIN");
            const before = await getItemCirculation(client);
            await client.query("INSERT INTO player_scavenge_state (player_id,backpack_key) VALUES ($1,'travel_pack')", [ids[0]]);
            await client.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'shoulder_bag',3)", [ids[0]]);
            await client.query("INSERT INTO base_items (player_id,item_key,quantity) VALUES ($1,'travel_pack',4)", [ids[0]]);
            await client.query("INSERT INTO bot_shop_resale_stock (item_key,quantity) VALUES ('explorers_backpack',5)");
            const afterBackpacks = await getItemCirculation(client);
            expect(afterBackpacks).toEqual(before);
            expect(itemPrices(afterBackpacks).get("iron_ore")).toBe(itemPrices(before).get("iron_ore"));
            await client.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'wild_berries',2)", [ids[0]]);
            await client.query("INSERT INTO base_items (player_id,item_key,quantity) VALUES ($1,'wild_berries',3)", [ids[0]]);
            await client.query("INSERT INTO bot_shop_resale_stock (item_key,quantity) VALUES ('wild_berries',7)");
            const after = await getItemCirculation(client);
            for (const key of ["small_pouch", "shoulder_bag", "travel_pack", "explorers_backpack"]) expect(after.has(key)).toBe(false);
            expect(Number(after.get("wild_berries")) - Number(before.get("wild_berries") ?? 0)).toBe(12);
        } finally {
            await client.query("ROLLBACK");
            client.release();
        }
    });

    test("serializes concurrent purchases, prevents overselling, and leaves sold-out stock visible", async () => {
        await db.pool.query("DELETE FROM bot_shop_stock");
        await db.pool.query("INSERT INTO bot_shop_stock (item_key,quantity,price) VALUES ('wild_berries',1,20)");
        const state = await shop.getBotShop();
        const price = state.items[0].price;
        const outcomes = await Promise.allSettled(ids.map(id => shop.buyBotShopItem(id, "wild_berries", 1, state.generation, price)));
        expect(outcomes.filter(outcome => outcome.status === "fulfilled")).toHaveLength(1);
        const stock = await shop.getBotShop();
        expect(stock.items[0].quantity).toBe(0);
        const balances = await db.pool.query("SELECT (data->>'balance')::int AS balance FROM players WHERE id=ANY($1::text[]) ORDER BY id", [ids]);
        expect(balances.rows.map(row => row.balance).sort((a, b) => a - b)).toEqual([10000 - price, 10000]);
        expect((await db.pool.query("SELECT SUM(quantity)::int AS count FROM player_items WHERE player_id=ANY($1::text[])", [ids])).rows[0].count).toBe(1);
        const history = await shop.getBotShopHistory(0);
        expect(history.entries).toHaveLength(1);
        expect(history.entries[0]).toMatchObject({ item_key: "wild_berries", quantity: 1, unit_price: String(price), total_price: String(price) });
    });

    test("rejects full backpacks and insufficient balances without changing stock", async () => {
        await db.pool.query("UPDATE bot_shop_stock SET quantity=2,price=20");
        await db.pool.query("UPDATE players SET data=jsonb_set(data,'{balance}','0'::jsonb) WHERE id=$1", [ids[0]]);
        const state = await shop.getBotShop();
        await expect(shop.buyBotShopItem(ids[0], "wild_berries", 1, state.generation, state.items[0].price)).rejects.toThrow("balance");
        await db.pool.query("UPDATE players SET data=jsonb_set(data,'{balance}','10000'::jsonb) WHERE id=$1", [ids[0]]);
        await db.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'fieldstone',10) ON CONFLICT (player_id,item_key) DO UPDATE SET quantity=10", [ids[0]]);
        const updated = await shop.getBotShop();
        await expect(shop.buyBotShopItem(ids[0], "wild_berries", 1, updated.generation, updated.items[0].price)).rejects.toThrow("backpack");
        expect((await shop.getBotShop()).items[0].quantity).toBe(2);
        expect((await shop.getBotShopHistory(0)).entries).toHaveLength(1);
    });

    test("viewing a current shop does not wait for the shop lock", async () => {
        const expected = await shop.getBotShop();
        const { ADVISORY_LOCKS } = await import("../src/core/advisoryLocks.js");
        const holder = await db.pool.connect();
        try {
            await holder.query("BEGIN");
            await holder.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.botShop]);
            const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("view waited for the shop lock")), 3000));
            expect(await Promise.race([shop.getBotShop(), timeout])).toEqual(expected);
        } finally {
            await holder.query("ROLLBACK");
            holder.release();
        }
    });

    test("restocks once when overdue and rejects stale prices after a developer refresh", async () => {
        const original = await shop.getBotShop();
        await db.pool.query("UPDATE bot_shop_state SET next_refresh_at=clock_timestamp()-interval '1 second'");
        const updated = await shop.getBotShop();
        expect(BigInt(updated.generation)).toBe(BigInt(original.generation) + 1n);
        await shop.refreshBotShop();
        await expect(shop.buyBotShopItem(ids[1], updated.items[0].key, 1, updated.generation, updated.items[0].price)).rejects.toThrow("restocked");
        expect(BigInt((await shop.getBotShop()).generation)).toBe(BigInt(updated.generation) + 1n);
    });

    test("commits an overdue restock when a purchase uses an expired generation", async () => {
        const old = await shop.getBotShop();
        await db.pool.query("UPDATE bot_shop_state SET next_refresh_at=clock_timestamp()-interval '1 second'");
        await expect(shop.buyBotShopItem(ids[1], old.items[0].key, 1, old.generation, old.items[0].price)).rejects.toThrow("restocked");
        expect(BigInt((await shop.getBotShop()).generation)).toBe(BigInt(old.generation) + 1n);
    });

    test("records purchases across restocks and excludes expired history", async () => {
        await db.pool.query("DELETE FROM bot_shop_stock");
        await db.pool.query("INSERT INTO bot_shop_stock (item_key,quantity,price) VALUES ('wild_berries',3,27)");
        await db.pool.query("DELETE FROM player_items WHERE player_id=$1", [ids[1]]);
        const state = await shop.getBotShop();
        const price = state.items[0].price;
        await shop.buyBotShopItem(ids[1], "wild_berries", 2, state.generation, price);
        let history = await shop.getBotShopHistory(0);
        expect(history.entries[0]).toMatchObject({ player_id: ids[1], player_name: ids[1], item_key: "wild_berries", quantity: 2, unit_price: String(price), total_price: String(price * 2) });
        await db.pool.query("UPDATE players SET data=jsonb_set(data,'{name}','\"New name\"'::jsonb) WHERE id=$1", [ids[1]]);
        expect((await shop.getBotShopHistory(0)).entries[0].player_name).toBe("New name");
        await shop.refreshBotShop();
        history = await shop.getBotShopHistory(0);
        expect(history.entries.some(row => row.player_id === ids[1] && row.unit_price === String(price))).toBe(true);
        await db.pool.query("UPDATE bot_shop_purchases SET purchased_at=clock_timestamp()-interval '31 days' WHERE player_id=$1 AND unit_price=$2", [ids[1], price]);
        history = await shop.getBotShopHistory(0);
        expect(history.entries.some(row => row.unit_price === String(price))).toBe(false);
    });

    test("keeps per-player alert read state and preserves newer restocks", async () => {
        const alert = await shop.botShopAlert(ids[0]);
        expect(alert.unread).toBe(true);
        await shop.readBotShopAlert(ids[0], alert.generation);
        expect((await shop.botShopAlert(ids[0])).unread).toBe(false);
        expect((await shop.botShopAlert(ids[1])).unread).toBe(true);
        await shop.refreshBotShop();
        await shop.readBotShopAlert(ids[0], alert.generation);
        expect((await shop.botShopAlert(ids[0])).unread).toBe(true);
        await expect(shop.readBotShopAlert(ids[0], "9999999999999999999")).rejects.toThrow("Invalid");
    });

    test("paginates purchases without including legacy price snapshots", async () => {
        await db.pool.query(`CREATE TABLE IF NOT EXISTS bot_shop_history (generation BIGINT, item_key TEXT, price BIGINT, refreshed_at TIMESTAMPTZ, sold_out_at TIMESTAMPTZ)`);
        await db.pool.query("INSERT INTO bot_shop_history VALUES (999,'fieldstone',99,now(),NULL)");
        await db.pool.query(`INSERT INTO bot_shop_purchases (player_id,item_key,quantity,unit_price)
            SELECT $1,'wild_berries',1,44 FROM generate_series(1,51)`, [ids[0]]);
        const first = await shop.getBotShopHistory(0);
        const next = await shop.getBotShopHistory(1);
        expect(first.entries).toHaveLength(50);
        expect(first.hasMore).toBe(true);
        expect(next.entries.length).toBeGreaterThan(0);
        expect([...first.entries, ...next.entries].some(entry => entry.item_key === "fieldstone")).toBe(false);
    });

    test("transfers sold items into persistent resale stock without changing circulation", async () => {
        const { getItemCirculation, sellPlayerItems } = await import("../src/game/items/itemStorage.js");
        await db.pool.query("DELETE FROM bot_shop_resale_stock");
        await db.pool.query("DELETE FROM player_items WHERE player_id=ANY($1::text[])", [ids]);
        await db.pool.query("UPDATE players SET data=jsonb_set(data,'{balance}','10000'::jsonb) WHERE id=ANY($1::text[])", [ids]);
        await db.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'wild_berries',4),($1,'fieldstone',3)", [ids[0]]);
        const before = await getItemCirculation();
        const rejected = await sellPlayerItems(ids[0], [{ item: "wild_berries", quantity: 2 }, { item: "fieldstone", quantity: 4 }]);
        expect(rejected.status).toBe("unowned");
        expect((await shop.getBotShop()).resaleItems).toEqual([]);
        const sale = await sellPlayerItems(ids[0], [{ item: "wild_berries", quantity: 3 }, { item: "fieldstone", quantity: 2 }]);
        expect(sale.status).toBe("sold");
        expect((await getItemCirculation()).get("wild_berries")).toBe(before.get("wild_berries"));
        expect((await getItemCirculation()).get("fieldstone")).toBe(before.get("fieldstone"));
        const stock = (await shop.getBotShop()).resaleItems;
        const price = stock.find(item => item.key === "wild_berries")!.price;
        expect(stock.find(item => item.key === "wild_berries")).toMatchObject({ price, quantity: 3 });
        expect(sale.status === "sold" && sale.items[0].proceeds).toBe(price * 3);
        await shop.refreshBotShop();
        await shop.initializeBotShop();
        expect((await shop.getBotShop()).resaleItems).toEqual(stock);
        await expect(shop.buyResaleItem(ids[1], "wild_berries", 1, price + 1)).rejects.toThrow("price has changed");
        await shop.buyResaleItem(ids[1], "wild_berries", 2, price);
        expect((await shop.getBotShop()).resaleItems.find(item => item.key === "wild_berries")?.quantity).toBe(1);
        expect((await getItemCirculation()).get("wild_berries")).toBe(before.get("wild_berries"));
        expect((await db.pool.query("SELECT quantity FROM player_items WHERE player_id=$1 AND item_key='wild_berries'", [ids[1]])).rows[0].quantity).toBe(2);
        expect((await shop.getBotShopHistory(0)).entries[0]).toMatchObject({ player_id: ids[1], item_key: "wild_berries", quantity: 2, unit_price: String(price) });
    });

    test("serializes concurrent resale purchases and rolls back rejected purchases", async () => {
        await db.pool.query("DELETE FROM player_items WHERE player_id=ANY($1::text[])", [ids]);
        await db.pool.query("UPDATE players SET data=jsonb_set(data,'{balance}','10000'::jsonb) WHERE id=ANY($1::text[])", [ids]);
        await db.pool.query(`INSERT INTO bot_shop_resale_stock (item_key,quantity) VALUES ('wild_berries',1)
            ON CONFLICT (item_key) DO UPDATE SET quantity=1`);
        const price = (await shop.getBotShop()).resaleItems.find(item => item.key === "wild_berries")!.price;
        await expect(shop.buyResaleItem(ids[0], "wild_berries", 0, price)).rejects.toThrow("Invalid purchase");
        await db.pool.query("UPDATE players SET data=jsonb_set(data,'{balance}','0'::jsonb) WHERE id=$1", [ids[0]]);
        await expect(shop.buyResaleItem(ids[0], "wild_berries", 1, price)).rejects.toThrow("balance");
        await db.pool.query("UPDATE players SET data=jsonb_set(data,'{balance}','10000'::jsonb) WHERE id=$1", [ids[0]]);
        await db.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'fieldstone',10)", [ids[0]]);
        const updated = (await shop.getBotShop()).resaleItems.find(item => item.key === "wild_berries")!.price;
        await expect(shop.buyResaleItem(ids[0], "wild_berries", 1, updated)).rejects.toThrow("backpack");
        expect((await shop.getBotShop()).resaleItems.find(item => item.key === "wild_berries")?.quantity).toBe(1);
        await db.pool.query("DELETE FROM player_items WHERE player_id=$1 AND item_key='fieldstone'", [ids[0]]);
        const current = (await shop.getBotShop()).resaleItems.find(item => item.key === "wild_berries")!.price;
        const outcomes = await Promise.allSettled(ids.map(id => shop.buyResaleItem(id, "wild_berries", 1, current)));
        expect(outcomes.filter(result => result.status === "fulfilled")).toHaveLength(1);
        expect(outcomes.filter(result => result.status === "rejected")).toHaveLength(1);
        expect((await shop.getBotShop()).resaleItems.some(item => item.key === "wild_berries")).toBe(false);
        const inventory = await db.pool.query("SELECT SUM(quantity)::int AS count FROM player_items WHERE player_id=ANY($1::text[]) AND item_key='wild_berries'", [ids]);
        expect(inventory.rows[0].count).toBe(1);
    });

    test("concurrent sales and purchases preserve inventory without deadlocks", async () => {
        const { getItemCirculation, sellPlayerItems } = await import("../src/game/items/itemStorage.js");
        await db.pool.query("DELETE FROM player_items WHERE player_id=ANY($1::text[])", [ids]);
        await db.pool.query("UPDATE players SET data=jsonb_set(data,'{balance}','10000'::jsonb) WHERE id=ANY($1::text[])", [ids]);
        await db.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'wild_berries',2),($2,'fieldstone',1)", ids);
        await db.pool.query(`INSERT INTO bot_shop_resale_stock (item_key,quantity) VALUES ('wild_berries',1)
            ON CONFLICT (item_key) DO UPDATE SET quantity=1`);
        const before = (await getItemCirculation()).get("wild_berries");
        const price = (await shop.getBotShop()).resaleItems.find(item => item.key === "wild_berries")!.price;
        const [sale] = await Promise.all([
            sellPlayerItems(ids[0], [{ item: "wild_berries", quantity: 1 }]),
            shop.buyResaleItem(ids[1], "wild_berries", 1, price),
        ]);
        expect(sale.status).toBe("sold");
        expect((await shop.getBotShop()).resaleItems.find(item => item.key === "wild_berries")?.quantity).toBe(1);
        expect((await getItemCirculation()).get("wild_berries")).toBe(before);
    });

    test("reprices both shops and rejects stale purchase and sale quotes", async () => {
        const { sellPlayerItems } = await import("../src/game/items/itemStorage.js");
        await db.pool.query("DELETE FROM player_items WHERE player_id=ANY($1::text[])", [ids]);
        await db.pool.query("DELETE FROM bot_shop_stock");
        await db.pool.query("DELETE FROM bot_shop_resale_stock");
        await db.pool.query("INSERT INTO bot_shop_stock (item_key,quantity,price,price_base) VALUES ('iron_ore',2,180,18)");
        await db.pool.query("INSERT INTO bot_shop_resale_stock (item_key,quantity) VALUES ('iron_ore',2)");
        await db.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'iron_ore',1)", [ids[0]]);
        const before = await shop.getBotShop();
        await db.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'moonleaf',1000)", [ids[0]]);
        const after = await shop.getBotShop();
        expect(after.items[0].price).toBeGreaterThan(before.items[0].price);
        expect(after.resaleItems[0].price).toBeGreaterThan(before.resaleItems[0].price);
        await expect(shop.buyBotShopItem(ids[1], "iron_ore", 1, before.generation, before.items[0].price)).rejects.toThrow("price has changed");
        await expect(shop.buyResaleItem(ids[1], "iron_ore", 1, before.resaleItems[0].price)).rejects.toThrow("price has changed");
        expect(await sellPlayerItems(ids[0], [{ item: "iron_ore", quantity: 1, expectedPrice: before.resaleItems[0].price }]))
            .toEqual({ status: "price-changed", key: "iron_ore" });
        const sale = await sellPlayerItems(ids[0], [{ item: "iron_ore", quantity: 1, expectedPrice: after.resaleItems[0].price }]);
        expect(sale.status === "sold" && sale.proceeds).toBe(after.resaleItems[0].price);
        const buyerBefore = await db.pool.query("SELECT (data->>'balance')::int AS balance FROM players WHERE id=$1", [ids[1]]);
        await shop.buyResaleItem(ids[1], "iron_ore", 1, after.resaleItems[0].price);
        await shop.buyBotShopItem(ids[1], "iron_ore", 1, after.generation, after.items[0].price);
        const buyerAfter = await db.pool.query("SELECT (data->>'balance')::int AS balance FROM players WHERE id=$1", [ids[1]]);
        expect(buyerAfter.rows[0].balance).toBe(buyerBefore.rows[0].balance - after.resaleItems[0].price - after.items[0].price);
    });

    test("persists the unlock-gated setting and does not resume it after prestige", async () => {
        const { getAutoSellSetting, setAutoSellSetting, scavengeForPlayer } = await import("../src/game/items/itemStorage.js");
        const { default: Player } = await import("../src/classes/Player.js");
        const invalidate = vi.spyOn(Player, "invalidate").mockResolvedValue();
        const id = `auto-setting-${randomUUID()}`;
        try {
            await db.pool.query("INSERT INTO players (id,data) VALUES ($1,$2::jsonb)", [id, JSON.stringify({ name: id, skills: [], prestige: 0 })]);
            expect(await getAutoSellSetting(id)).toEqual({ unlocked: false, enabled: false });
            expect(await setAutoSellSetting(id, true)).toBe("locked");
            expect(await setAutoSellSetting(id, false)).toEqual({ unlocked: false, enabled: false });
            await db.pool.query("UPDATE players SET data=jsonb_set(data,'{skills}','[\"auto_sell\"]'::jsonb) WHERE id=$1", [id]);
            expect(await setAutoSellSetting(id, true)).toEqual({ unlocked: true, enabled: true });
            expect(await getAutoSellSetting(id)).toEqual({ unlocked: true, enabled: true });
            await db.pool.query("UPDATE players SET data=jsonb_set(data,'{skills}','[]'::jsonb) WHERE id=$1", [id]);
            expect(await getAutoSellSetting(id)).toEqual({ unlocked: false, enabled: false });
            const first = await scavengeForPlayer(id, () => 0);
            if (first.status !== "found") throw new Error("Expected find");
            expect(first.finds[0].autoSale).toBeUndefined();
            await db.pool.query("UPDATE players SET data=jsonb_set(data,'{skills}','[\"auto_sell\"]'::jsonb) WHERE id=$1", [id]);
            expect(await setAutoSellSetting(id, false)).toEqual({ unlocked: true, enabled: false });
            await db.pool.query("UPDATE player_scavenge_state SET next_scavenge_at=NULL WHERE player_id=$1", [id]);
            const second = await scavengeForPlayer(id, () => 0);
            if (second.status !== "found") throw new Error("Expected find");
            expect(second.finds[0].autoSale).toBeUndefined();
            await setAutoSellSetting(id, true);
            await db.pool.query("UPDATE players SET data=jsonb_set(jsonb_set(data,'{prestige}','1'::jsonb),'{skills}','[]'::jsonb) WHERE id=$1", [id]);
            expect(await getAutoSellSetting(id)).toEqual({ unlocked: false, enabled: false });
            await db.pool.query("UPDATE players SET data=jsonb_set(data,'{skills}','[\"auto_sell\"]'::jsonb) WHERE id=$1", [id]);
            expect(await getAutoSellSetting(id)).toEqual({ unlocked: true, enabled: false });
            await db.pool.query("UPDATE player_scavenge_state SET next_scavenge_at=NULL WHERE player_id=$1", [id]);
            const result = await scavengeForPlayer(id, () => 0);
            expect(result.status).toBe("found");
            if (result.status !== "found") throw new Error("Expected find");
            expect(result.finds[0].autoSale).toBeUndefined();
            expect((await db.pool.query("SELECT quantity FROM player_items WHERE player_id=$1 AND item_key=$2", [id, result.finds[0].key])).rows[0].quantity).toBe(3);
        } finally {
            invalidate.mockRestore();
        }
    });

    test("sells only new finds at their circulating price and rolls back an unsafe stock increment", async () => {
        const { getItemCirculation, getRecentScavengeScores, setAutoSellSetting, scavengeForPlayer } = await import("../src/game/items/itemStorage.js");
        const { itemPrices } = await import("../src/game/items/itemPricing.js");
        const { default: Player } = await import("../src/classes/Player.js");
        const invalidate = vi.spyOn(Player, "invalidate").mockResolvedValue();
        const id = `auto-sale-${randomUUID()}`;
        try {
            await db.pool.query("INSERT INTO players (id,data) VALUES ($1,$2::jsonb)", [id, JSON.stringify({ name: id, balance: 100, skills: ["auto_sell"], prestige: 0 })]);
            await db.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'wild_berries',3)", [id]);
            await db.pool.query("INSERT INTO player_item_bonuses (player_id,bonus_type,multiplier,expires_at) VALUES ($1,'extraFindChance',0.5,now()+interval '1 hour')", [id]);
            await setAutoSellSetting(id, true);
            const before = await getItemCirculation();
            const scoreBefore = (await getRecentScavengeScores()).get("wild_berries") ?? 0;
            const result = await scavengeForPlayer(id, () => 0);
            if (result.status !== "found" || result.finds[0].autoSale?.status !== "sold") throw new Error("Expected auto-sale");
            const find = result.finds[0];
            if (find.autoSale?.status !== "sold") throw new Error("Expected auto-sale");
            expect(find.key).toBe("wild_berries");
            expect(find.quantity).toBe(2);
            expect((await getRecentScavengeScores()).get(find.key)).toBeCloseTo(scoreBefore + 1, 2);
            const after = await getItemCirculation();
            expect(BigInt(after.get(find.key)!) - BigInt(before.get(find.key) ?? "0")).toBe(2n);
            expect(find.autoSale.proceeds).toBe(itemPrices(after).get(find.key)! * 2);
            expect((await db.pool.query("SELECT quantity FROM player_items WHERE player_id=$1 AND item_key=$2", [id, find.key])).rows[0].quantity).toBe(3);
            expect((await db.pool.query("SELECT (data->>'balance')::numeric AS balance FROM players WHERE id=$1", [id])).rows[0].balance).toBe(String(100 + find.autoSale.proceeds));
            const stock = await db.pool.query("SELECT quantity FROM bot_shop_resale_stock WHERE item_key=$1", [find.key]);
            expect(BigInt(stock.rows[0].quantity)).toBeGreaterThanOrEqual(2n);
            await db.pool.query("UPDATE bot_shop_resale_stock SET quantity=9007199254740991 WHERE item_key=$1", [find.key]);
            await db.pool.query("UPDATE player_scavenge_state SET next_scavenge_at=NULL WHERE player_id=$1", [id]);
            const playerBefore = (await db.pool.query("SELECT data FROM players WHERE id=$1", [id])).rows[0].data;
            await expect(scavengeForPlayer(id, () => 0)).rejects.toThrow();
            expect((await db.pool.query("SELECT data FROM players WHERE id=$1", [id])).rows[0].data).toEqual(playerBefore);
            expect((await db.pool.query("SELECT quantity FROM bot_shop_resale_stock WHERE item_key=$1", [find.key])).rows[0].quantity).toBe("9007199254740991");
            expect((await db.pool.query("SELECT next_scavenge_at FROM player_scavenge_state WHERE player_id=$1", [id])).rows[0].next_scavenge_at).toBeNull();
            await db.pool.query("UPDATE bot_shop_resale_stock SET quantity=$2 WHERE item_key=$1", [find.key, stock.rows[0].quantity]);
        } finally {
            invalidate.mockRestore();
        }
    });

    test("keeps protected finds, fails closed for missing recipes, and still blocks full backpacks", async () => {
        const { setAutoSellSetting, scavengeForPlayer } = await import("../src/game/items/itemStorage.js");
        const { default: Player } = await import("../src/classes/Player.js");
        const invalidate = vi.spyOn(Player, "invalidate").mockResolvedValue();
        const id = `auto-protected-${randomUUID()}`;
        try {
            await db.pool.query("INSERT INTO players (id,data) VALUES ($1,$2::jsonb)", [id, JSON.stringify({ name: id, skills: ["auto_sell"], prestige: 0 })]);
            await setAutoSellSetting(id, true);
            await db.pool.query("INSERT INTO player_recipe_pins (player_id,pinned_recipes,protect_items) VALUES ($1,ARRAY['healing_balm'],true)", [id]);
            const protectedFind = await scavengeForPlayer(id, () => 0);
            expect(protectedFind).toMatchObject({ status: "found", finds: [{ key: "wild_berries", pinnedIngredient: true, autoSale: { status: "protected" } }] });
            await db.pool.query("UPDATE player_recipe_pins SET pinned_recipes=ARRAY['removed_recipe'] WHERE player_id=$1", [id]);
            await db.pool.query("UPDATE player_scavenge_state SET next_scavenge_at=NULL WHERE player_id=$1", [id]);
            expect(await scavengeForPlayer(id, () => 0)).toMatchObject({ status: "found", finds: [{ autoSale: { status: "protection-unavailable" } }] });
            await db.pool.query("UPDATE player_recipe_pins SET pinned_recipes=ARRAY['healing_balm'],protect_items=false WHERE player_id=$1", [id]);
            await db.pool.query("UPDATE player_scavenge_state SET next_scavenge_at=NULL WHERE player_id=$1", [id]);
            expect(await scavengeForPlayer(id, () => 0)).toMatchObject({ status: "found", finds: [{ pinnedIngredient: true, autoSale: { status: "sold" } }] });
            await db.pool.query("UPDATE player_items SET quantity=10 WHERE player_id=$1 AND item_key='wild_berries'", [id]);
            await db.pool.query("UPDATE player_scavenge_state SET next_scavenge_at=NULL WHERE player_id=$1", [id]);
            expect(await scavengeForPlayer(id, () => 0)).toEqual({ status: "full", used: 10, capacity: 10 });
        } finally {
            invalidate.mockRestore();
        }
    });

    test("combines item, category and rarity protections for manual and automatic sales", async () => {
        const { getSaleProtections, setSaleProtection, setAutoSellSetting, scavengeForPlayer, sellPlayerItem, sellPlayerItems } = await import("../src/game/items/itemStorage.js");
        const { default: Player } = await import("../src/classes/Player.js");
        const invalidate = vi.spyOn(Player, "invalidate").mockResolvedValue();
        const id = `sale-protection-${randomUUID()}`;
        try {
            await db.pool.query("INSERT INTO players (id,data) VALUES ($1,$2::jsonb)", [id, JSON.stringify({ name: id, balance: 100, skills: ["auto_sell"], prestige: 0 })]);
            await db.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'wild_berries',2),($1,'iron_ore',1),($1,'amber_shard',1)", [id]);
            await Promise.all([
                setSaleProtection(id, "item", "wild_berries", true),
                setSaleProtection(id, "category", "Consumable", true),
                setSaleProtection(id, "rarity", "Common", true),
            ]);
            expect(await getSaleProtections(id)).toEqual({ items: ["wild_berries"], categories: ["Consumable"], rarities: ["Common"] });
            expect(await sellPlayerItem(id, "wild_berries", 1)).toEqual({ status: "protected" });
            await setAutoSellSetting(id, true);
            await setSaleProtection(id, "category", "Consumable", false);
            await setSaleProtection(id, "rarity", "Common", false);
            expect(await scavengeForPlayer(id, () => 0)).toMatchObject({ status: "found", finds: [{ key: "wild_berries", autoSale: { status: "protected" } }] });
            await setSaleProtection(id, "category", "Consumable", true);
            await setSaleProtection(id, "rarity", "Common", true);
            await setSaleProtection(id, "item", "wild_berries", false);
            expect(await sellPlayerItem(id, "wild_berries", 1)).toEqual({ status: "protected" });
            await db.pool.query("UPDATE player_scavenge_state SET next_scavenge_at=NULL WHERE player_id=$1", [id]);
            expect(await scavengeForPlayer(id, () => 0)).toMatchObject({ status: "found", finds: [{ autoSale: { status: "protected" } }] });
            await setSaleProtection(id, "category", "Consumable", false);
            expect(await sellPlayerItem(id, "wild_berries", 1)).toEqual({ status: "protected" });
            await db.pool.query("UPDATE player_scavenge_state SET next_scavenge_at=NULL WHERE player_id=$1", [id]);
            expect(await scavengeForPlayer(id, () => 0)).toMatchObject({ status: "found", finds: [{ autoSale: { status: "protected" } }] });
            await setSaleProtection(id, "rarity", "Common", false);
            expect(await sellPlayerItem(id, "wild_berries", 1)).toMatchObject({ status: "sold" });
            await setSaleProtection(id, "category", "Material", true);
            expect(await sellPlayerItems(id, [{ item: "amber_shard", quantity: 1 }, { item: "iron_ore", quantity: 1 }]))
                .toEqual({ status: "protected", key: "iron_ore" });
            expect((await db.pool.query("SELECT quantity FROM player_items WHERE player_id=$1 AND item_key='amber_shard'", [id])).rows[0].quantity).toBe(1);
            await setSaleProtection(id, "category", "Material", false);
            await setSaleProtection(id, "rarity", "Uncommon", true);
            expect(await sellPlayerItem(id, "iron_ore", 1)).toEqual({ status: "protected" });
            expect(await sellPlayerItem(id, "amber_shard", 1)).toMatchObject({ status: "sold" });
        } finally {
            invalidate.mockRestore();
        }
    });

    test("stacked consumable and lootbox boosts add their bonuses instead of multiplying", async () => {
        const { consumePlayerItem } = await import("../src/game/items/itemStorage.js");
        const { useLootboxBoost } = await import("../src/game/items/lootboxStorage.js");
        const Player = (await import("../src/classes/Player.js")).default;
        const invalidate = vi.spyOn(Player, "invalidate").mockResolvedValue();
        const id = `boost-stack-${randomUUID()}`;
        try {
            await db.pool.query("INSERT INTO players (id,data) VALUES ($1,$2::jsonb)", [id, JSON.stringify({ name: id, balance: 0, prestige: 0 })]);
            await db.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'moonleaf',2),($1,'potato',2)", [id]);
            await db.pool.query(`INSERT INTO player_lootbox_boosts (player_id,bonus_type,multiplier,duration_minutes)
                VALUES ($1,'lootboxRarity',1.2,30),($1,'lootboxRarity',1.2,30)`, [id]);
            for (let i = 0; i < 2; i++) {
                await consumePlayerItem(id, "moonleaf");
                await consumePlayerItem(id, "potato");
            }
            const boosts = (await db.pool.query<{ id: string }>("SELECT id::text FROM player_lootbox_boosts WHERE player_id=$1", [id])).rows;
            for (const boost of boosts) await useLootboxBoost(id, boost.id);
            const active = new Map((await db.pool.query<{ bonus_type: string; multiplier: number; minutes: number }>(
                `SELECT bonus_type,multiplier,round(extract(epoch FROM expires_at-now())/60)::int AS minutes
                 FROM player_item_bonuses WHERE player_id=$1`, [id])).rows.map(row => [row.bonus_type, row]));
            expect(active.get("scavengeRarity")?.multiplier).toBeCloseTo(1.4);
            expect(active.get("scavengeRarity")?.minutes).toBe(60);
            expect(active.get("extraFindChance")?.multiplier).toBeCloseTo(0.06);
            expect(active.get("lootboxRarity")?.multiplier).toBeCloseTo(1.4);
            expect(active.get("lootboxRarity")?.minutes).toBe(60);
        } finally {
            invalidate.mockRestore();
        }
    });

    test("a bot sale waits for an in-flight sale protection update", async () => {
        const { setSaleProtection, sellPlayerItem } = await import("../src/game/items/itemStorage.js");
        const id = `sale-lock-${randomUUID()}`;
        await db.pool.query("INSERT INTO players (id,data) VALUES ($1,$2::jsonb)", [id, JSON.stringify({ name: id })]);
        await db.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'wild_berries',1)", [id]);
        await setSaleProtection(id, "item", "wild_berries", false);
        const client = await db.pool.connect();
        try {
            await client.query("BEGIN");
            await client.query("SELECT player_id FROM player_sale_protections WHERE player_id=$1 FOR UPDATE", [id]);
            let finished = false;
            const sale = sellPlayerItem(id, "wild_berries", 1).then(result => { finished = true; return result; });
            await new Promise(resolve => setTimeout(resolve, 50));
            expect(finished).toBe(false);
            await client.query("UPDATE player_sale_protections SET protected_items=ARRAY['wild_berries'] WHERE player_id=$1", [id]);
            await client.query("COMMIT");
            expect(await sale).toEqual({ status: "protected" });
        } finally {
            await client.query("ROLLBACK");
            client.release();
        }
    });
});
