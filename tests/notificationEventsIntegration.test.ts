import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { randomUUID } from "node:crypto";
import * as webPush from "web-push";
vi.mock("web-push", async importOriginal => ({ ...await importOriginal<typeof import("web-push")>(), sendNotification: vi.fn() }));

const databaseUrl = process.env.NOTIFICATION_TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)("notification events on PostgreSQL", () => {
    let db: typeof import("../src/core/database.js");
    let notifications: typeof import("../src/game/players/notifications.js");
    const user = `notification-events-${randomUUID()}`;
    const other = `notification-events-${randomUUID()}`;

    beforeAll(async () => {
        process.env.POSTGRES_URL = databaseUrl;
        process.env.REDIS_URL = "redis://127.0.0.1:19865";
        const keys = webPush.generateVAPIDKeys();
        process.env.WEB_PUSH_PUBLIC_KEY = keys.publicKey;
        process.env.WEB_PUSH_PRIVATE_KEY = keys.privateKey;
        process.env.WEB_PUSH_SUBJECT = "mailto:test@example.com";
        db = await import("../src/core/database.js");
        notifications = await import("../src/game/players/notifications.js");
        await db.initDatabase();
        await db.pool.query("INSERT INTO players (id,data) VALUES ($1,'{\"balance\":10000}'),($2,'{\"balance\":10000}')", [user, other]);
        await db.pool.query("UPDATE notification_preferences SET mode='off' WHERE user_id=ANY($1::text[])", [[user, other]]);
    });
    afterAll(async () => {
        vi.restoreAllMocks();
        await db.pool.end();
    });

    test("timers notify once, skip old deadlines and include each eligible auction participant", async () => {
        const late = `notification-late-${randomUUID()}`;
        await db.pool.query("INSERT INTO players (id,data) VALUES ($1,'{}')", [late]);
        await db.pool.query("UPDATE notification_preferences SET mode='off' WHERE user_id=$1", [late]);
        await db.pool.query(`INSERT INTO notification_preferences (user_id,type,mode,enabled_at)
            SELECT $1,type,'push',clock_timestamp()-interval '2 hours'
            FROM unnest(ARRAY['scavenge_ready','building_complete','farm_ready','auction_reminder_5',
                'auction_reminder_15','auction_reminder_60']) type
            ON CONFLICT (user_id,type) DO UPDATE SET mode=EXCLUDED.mode,enabled_at=EXCLUDED.enabled_at`, [user]);
        await db.pool.query(`INSERT INTO notification_preferences (user_id,type,mode,enabled_at) VALUES
            ($1,'scavenge_ready','inbox',clock_timestamp()),($1,'auction_reminder_5','inbox',clock_timestamp()-interval '2 hours')
            ON CONFLICT (user_id,type) DO UPDATE SET mode=EXCLUDED.mode,enabled_at=EXCLUDED.enabled_at`, [other]);
        await db.pool.query(`INSERT INTO notification_preferences (user_id,type,mode,enabled_at)
            VALUES ($1,'auction_reminder_5','inbox',clock_timestamp()-interval '2 hours')
            ON CONFLICT (user_id,type) DO UPDATE SET mode=EXCLUDED.mode,enabled_at=EXCLUDED.enabled_at`, [late]);
        await db.pool.query(`INSERT INTO player_scavenge_state (player_id,next_scavenge_at)
            VALUES ($1,clock_timestamp()-interval '1 minute'),($2,clock_timestamp()-interval '1 minute')`, [user, other]);
        await db.pool.query("INSERT INTO player_bases (player_id) VALUES ($1)", [user]);
        await db.pool.query(`INSERT INTO base_buildings (player_id,slot,kind,ready_at)
            VALUES ($1,1,'farm',clock_timestamp()-interval '1 minute')`, [user]);
        await db.pool.query(`INSERT INTO base_farm_fields (player_id,field,seed,ready_at)
            VALUES ($1,1,'seed_common',clock_timestamp()-interval '1 minute')`, [user]);
        const auction = await db.pool.query<{ id: string }>(`INSERT INTO auctions
            (seller_id,asset,title,description,starting_price,daily_fee,ends_at,next_fee_at)
            VALUES ($1,'{}','Test','',100,1,clock_timestamp()+interval '4 minutes',clock_timestamp()+interval '1 day') RETURNING id::text`, [other]);
        await db.pool.query(`INSERT INTO auction_bids (auction_id,bidder_id,amount,created_at)
            VALUES ($1,$2,100,clock_timestamp()-interval '90 minutes'),
                   ($1,$2,105,clock_timestamp()-interval '80 minutes'),
                   ($1,$3,110,clock_timestamp()-interval '70 minutes'),
                   ($1,$4,115,clock_timestamp())`, [auction.rows[0].id, user, other, late]);
        const expired = await db.pool.query<{ id: string }>(`INSERT INTO auctions
            (seller_id,asset,title,description,starting_price,daily_fee,ends_at,next_fee_at)
            VALUES ($1,'{}','Expired','',100,1,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 day') RETURNING id::text`, [other]);
        await db.pool.query(`INSERT INTO auction_bids (auction_id,bidder_id,amount,created_at)
            VALUES ($1,$2,100,clock_timestamp()-interval '2 hours')`, [expired.rows[0].id, user]);
        await notifications.tickNotificationTimers();
        await notifications.tickNotificationTimers();
        const rows = await db.pool.query<{ user_id: string; title: string }>(
            "SELECT user_id,title FROM notifications WHERE user_id=ANY($1::text[]) ORDER BY id", [[user, other]]);
        expect(rows.rows.filter(row => row.user_id === user)).toHaveLength(6);
        expect(rows.rows.filter(row => row.user_id === other)).toEqual([{ user_id: other, title: "Auction ending soon" }]);
        expect((await db.pool.query("SELECT id FROM notifications WHERE user_id=$1", [late])).rows).toHaveLength(0);
        expect((await db.pool.query("SELECT * FROM notification_push_queue")).rows).toHaveLength(6);
        await db.pool.query("UPDATE player_scavenge_state SET next_scavenge_at=clock_timestamp()-interval '1 second' WHERE player_id=$1", [user]);
        await notifications.tickNotificationTimers();
        expect((await db.pool.query("SELECT id FROM notifications WHERE user_id=$1 AND title='Scavenging is ready'", [user])).rows).toHaveLength(2);
        await (await import("../src/game/economy/auctionStorage.js")).endAuction(auction.rows[0].id, other);
        expect((await db.pool.query("SELECT notification_id FROM notification_push_queue WHERE type LIKE 'auction_reminder_%'")).rows).toHaveLength(0);
    });

    test("pinned recipes notify on committed ready transitions, not transient inventory states", async () => {
        const recipes = await import("../src/game/items/recipePins.js");
        const ingredients = recipes.recipeIngredients("iron_pick");
        if (!ingredients?.length) throw new Error("Missing test recipe ingredients");
        await db.pool.query("UPDATE notification_preferences SET mode='inbox' WHERE user_id=$1 AND type='recipe_ready'", [user]);
        await recipes.changeRecipePin(user, "iron_pick", "pin");
        const client = await db.pool.connect();
        try {
            await client.query("BEGIN");
            for (const ingredient of ingredients) {
                await client.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,$2,$3)",
                    [user, ingredient.key, ingredient.quantity]);
            }
            await client.query("DELETE FROM player_items WHERE player_id=$1 AND item_key=$2", [user, ingredients[0].key]);
            await client.query("COMMIT");
        } finally { client.release(); }
        const count = async () => (await db.pool.query("SELECT id FROM notifications WHERE user_id=$1 AND title='Recipe ready'", [user])).rowCount;
        expect(await count()).toBe(0);
        await db.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,$2,$3)",
            [user, ingredients[0].key, ingredients[0].quantity]);
        expect(await count()).toBe(1);
        await db.pool.query("UPDATE player_items SET quantity=quantity+1 WHERE player_id=$1 AND item_key=$2", [user, ingredients[0].key]);
        expect(await count()).toBe(1);
        await db.pool.query("DELETE FROM player_items WHERE player_id=$1 AND item_key=$2", [user, ingredients[0].key]);
        await db.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,$2,$3)",
            [user, ingredients[0].key, ingredients[0].quantity]);
        expect(await count()).toBe(2);
        await recipes.changeRecipePin(user, "iron_pick", "unpin");
    });

    test("pinned backpack recipes count the equipped backpack and react to an upgrade", async () => {
        const recipes = await import("../src/game/items/recipePins.js");
        const ingredients = recipes.recipeIngredients("travel_pack");
        if (!ingredients) throw new Error("Missing test backpack recipe");
        await recipes.changeRecipePin(user, "travel_pack", "pin");
        for (const ingredient of ingredients.filter(row => row.key !== "shoulder_bag")) {
            await db.pool.query(`INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,$2,$3)
                ON CONFLICT (player_id,item_key) DO UPDATE SET quantity=EXCLUDED.quantity`, [user, ingredient.key, ingredient.quantity]);
        }
        const count = async () => (await db.pool.query(
            "SELECT id FROM notifications WHERE user_id=$1 AND title='Recipe ready' AND message LIKE '%Travel Pack%'", [user])).rowCount;
        expect(await count()).toBe(0);
        await db.pool.query("UPDATE player_scavenge_state SET backpack_key='shoulder_bag' WHERE player_id=$1", [user]);
        expect(await count()).toBe(1);
        await db.pool.query("UPDATE player_scavenge_state SET backpack_key='small_pouch' WHERE player_id=$1", [user]);
        await db.pool.query("UPDATE player_scavenge_state SET backpack_key='shoulder_bag' WHERE player_id=$1", [user]);
        expect(await count()).toBe(2);
        await recipes.changeRecipePin(user, "travel_pack", "unpin");
    });

    test("bank income is credited without a visit and reports the actual amount", async () => {
        const base = await import("../src/game/base/baseStorage.js");
        await db.pool.query("UPDATE notification_preferences SET mode='inbox',enabled_at=clock_timestamp()-interval '2 days' WHERE user_id=$1 AND type='bank_income'", [user]);
        await db.pool.query("UPDATE player_bases SET money=49990 WHERE player_id=$1", [user]);
        await db.pool.query(`INSERT INTO base_buildings (player_id,slot,kind,ready_at,last_paid_at)
            VALUES ($1,2,'bank',clock_timestamp()-interval '2 days',clock_timestamp()-interval '1 day 1 minute')`, [user]);
        await base.tickBaseIncome();
        await base.tickBaseIncome();
        const notes = await db.pool.query<{ message: string }>("SELECT message FROM notifications WHERE user_id=$1 AND title='Bank income'", [user]);
        expect(notes.rows).toEqual([{ message: "Your bank generated $10 in income." }]);
        expect((await db.pool.query("SELECT money FROM player_bases WHERE player_id=$1", [user])).rows[0].money).toBe(50000);
    });

    test("push retries only devices that have not succeeded", async () => {
        await db.pool.query("DELETE FROM notification_push_queue");
        await db.pool.query("UPDATE notification_preferences SET mode='push' WHERE user_id=$1 AND type='auction_bid'", [user]);
        const endpoints = ["https://fcm.googleapis.com/fcm/send/one", "https://fcm.googleapis.com/fcm/send/two"];
        for (const endpoint of endpoints) {
            await db.pool.query("INSERT INTO notification_push_subscriptions (endpoint,user_id,p256dh,auth) VALUES ($1,$2,'key','auth')", [endpoint, user]);
        }
        await notifications.createEventNotification(db.pool, user, "auction_bid", "Bid", "A bid", "/auction");
        const send = vi.mocked(webPush.sendNotification)
            .mockResolvedValueOnce({ statusCode: 201, body: "", headers: {} })
            .mockRejectedValueOnce(new webPush.WebPushError("temporary", 503, {}, "", endpoints[1]))
            .mockResolvedValue({ statusCode: 201, body: "", headers: {} });
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        await notifications.tickNotificationPush();
        expect(JSON.parse(String(send.mock.calls[0][1]))).toEqual({ title: "Bid", body: "A bid" });
        expect((await db.pool.query("SELECT attempts FROM notification_push_queue")).rows[0].attempts).toBe(1);
        await db.pool.query("UPDATE notification_push_queue SET next_attempt=clock_timestamp()-interval '1 second'");
        await notifications.tickNotificationPush();
        expect(send.mock.calls.map(call => call[0].endpoint)).toEqual([endpoints[0], endpoints[1], endpoints[1]]);
        expect((await db.pool.query("SELECT notification_id FROM notification_push_queue")).rows).toHaveLength(0);
        await notifications.createEventNotification(db.pool, user, "auction_bid", "Old reminder", "An old alert", "/auction");
        await db.pool.query("UPDATE notification_push_queue SET not_after=clock_timestamp()-interval '1 second'");
        await notifications.tickNotificationPush();
        expect(send).toHaveBeenCalledTimes(3);
        expect((await db.pool.query("SELECT notification_id FROM notification_push_queue")).rows).toHaveLength(0);
        log.mockRestore();
    });

    test("restocks notify subscribers and hatching waits for companion space", async () => {
        const shop = await import("../src/game/economy/botShop.js");
        const base = await import("../src/game/base/baseStorage.js");
        const pushUser = `notification-shop-push-${randomUUID()}`;
        await db.pool.query("INSERT INTO players (id,data) VALUES ($1,'{}')", [pushUser]);
        await db.pool.query("UPDATE notification_preferences SET mode='push' WHERE user_id=$1 AND type='shop_restock'", [pushUser]);
        await db.pool.query("UPDATE notification_preferences SET mode='off' WHERE user_id=$1 AND type='shop_restock'", [user]);
        await db.pool.query("UPDATE notification_preferences SET mode='inbox' WHERE user_id=$1 AND type IN ('shop_restock','egg_hatched')", [other]);
        await shop.refreshBotShop();
        const shopNotes = await db.pool.query<{ user_id: string; link: string; queued: boolean }>(
            `SELECT n.user_id,n.link,(q.notification_id IS NOT NULL) AS queued FROM notifications n
             LEFT JOIN notification_push_queue q ON q.notification_id=n.id
             WHERE n.user_id=ANY($1::text[]) AND n.title='Shop restocked' ORDER BY n.user_id`, [[user, other, pushUser]]);
        expect(shopNotes.rows).toEqual(expect.arrayContaining([
            { user_id: other, link: "/store#bot-shop", queued: false },
            { user_id: pushUser, link: "/store#bot-shop", queued: true },
        ]));
        expect(shopNotes.rows).toHaveLength(2);
        await db.pool.query("INSERT INTO player_bases (player_id) VALUES ($1)", [other]);
        for (let i = 0; i < 5; i++) {
            await db.pool.query(`INSERT INTO companion_instances (companion_key,base_player_id,gender,hp,dmg,def,spd,crit)
                VALUES ('mossprout',$1,'M',10,10,10,10,10)`, [other]);
        }
        await db.pool.query(`INSERT INTO base_eggs (player_id,companion_key,gender,hp,dmg,def,spd,crit,ready_at)
            VALUES ($1,'mossprout','M',10,10,10,10,10,clock_timestamp()-interval '1 minute')`, [other]);
        await base.tickBaseBreeding();
        expect((await db.pool.query("SELECT id FROM notifications WHERE user_id=$1 AND title='An egg hatched'", [other])).rows).toHaveLength(0);
        await db.pool.query("DELETE FROM companion_instances WHERE id=(SELECT id FROM companion_instances WHERE base_player_id=$1 LIMIT 1)", [other]);
        await base.tickBaseBreeding();
        await base.tickBaseBreeding();
        expect((await db.pool.query("SELECT id FROM notifications WHERE user_id=$1 AND title='An egg hatched'", [other])).rows).toHaveLength(1);
    });

    test("withdrawing ingredients from a base triggers pinned recipe readiness", async () => {
        const owner = `notification-transfer-${randomUUID()}`;
        const recipes = await import("../src/game/items/recipePins.js");
        const base = await import("../src/game/base/baseStorage.js");
        const Player = (await import("../src/classes/Player.js")).default;
        const invalidate = vi.spyOn(Player, "invalidate").mockResolvedValue();
        await db.pool.query("INSERT INTO players (id,data) VALUES ($1,'{}')", [owner]);
        await db.pool.query("INSERT INTO player_bases (player_id) VALUES ($1)", [owner]);
        await recipes.changeRecipePin(owner, "healing_balm", "pin");
        await db.pool.query("INSERT INTO base_items (player_id,item_key,quantity) VALUES ($1,'wild_berries',3),($1,'moonleaf',1)", [owner]);
        await base.transferBase(owner, { direction: "withdraw", kind: "item", key: "wild_berries", quantity: 3 });
        expect((await db.pool.query("SELECT id FROM notifications WHERE user_id=$1", [owner])).rows).toHaveLength(0);
        await base.transferBase(owner, { direction: "withdraw", kind: "item", key: "moonleaf", quantity: 1 });
        expect((await db.pool.query("SELECT message FROM notifications WHERE user_id=$1", [owner])).rows)
            .toEqual([{ message: "You have all ingredients for Healing Balm." }]);
        invalidate.mockRestore();
    });

    test("defaults apply to new and existing players without overwriting choices or alerting old timers", async () => {
        const owner = `notification-defaults-${randomUUID()}`;
        await db.pool.query("INSERT INTO players (id,data) VALUES ($1,'{}')", [owner]);
        let prefs = await db.pool.query<{ type: string; mode: string }>(
            "SELECT type,mode FROM notification_preferences WHERE user_id=$1", [owner]);
        expect(prefs.rows).toHaveLength(notifications.notificationTypes.length);
        expect(prefs.rows.every(row => row.mode === "inbox")).toBe(true);
        await notifications.createEventNotification(db.pool, owner, "auction_bid", "Default bid", "A bid", "/auction");
        expect((await db.pool.query("SELECT id FROM notifications WHERE user_id=$1 AND title='Default bid'", [owner])).rows).toHaveLength(1);
        expect((await db.pool.query(`SELECT q.notification_id FROM notification_push_queue q JOIN notifications n
            ON n.id=q.notification_id WHERE n.user_id=$1`, [owner])).rows).toHaveLength(0);
        await db.pool.query("DELETE FROM notification_preferences WHERE user_id=$1 AND type NOT IN ('auction_bid','auction_outbid')", [owner]);
        await db.pool.query("UPDATE notification_preferences SET mode='off' WHERE user_id=$1 AND type='auction_bid'", [owner]);
        await db.pool.query("UPDATE notification_preferences SET mode='push' WHERE user_id=$1 AND type='auction_outbid'", [owner]);
        await db.pool.query("DELETE FROM notification_preference_users WHERE user_id=$1", [owner]);
        await db.pool.query("INSERT INTO player_scavenge_state (player_id,next_scavenge_at) VALUES ($1,clock_timestamp()-interval '1 hour')", [owner]);
        await notifications.initializeNotifications();
        await notifications.initializeNotifications();
        prefs = await db.pool.query("SELECT type,mode FROM notification_preferences WHERE user_id=$1", [owner]);
        expect(prefs.rows).toHaveLength(notifications.notificationTypes.length);
        expect(prefs.rows.find(row => row.type === "auction_bid")?.mode).toBe("off");
        expect(prefs.rows.find(row => row.type === "auction_outbid")?.mode).toBe("push");
        await notifications.tickNotificationTimers();
        expect((await db.pool.query("SELECT id FROM notifications WHERE user_id=$1 AND title='Scavenging is ready'", [owner])).rows).toHaveLength(0);
    });

    test("bank alerts exclude accrued income from before the default was enabled", async () => {
        const owner = `notification-bank-${randomUUID()}`;
        await db.pool.query("INSERT INTO players (id,data) VALUES ($1,'{}')", [owner]);
        await db.pool.query("INSERT INTO player_bases (player_id,money) VALUES ($1,1000)", [owner]);
        await db.pool.query(`INSERT INTO base_buildings (player_id,slot,kind,ready_at,last_paid_at)
            VALUES ($1,1,'bank',clock_timestamp()-interval '4 days',clock_timestamp()-interval '3 days 1 hour')`, [owner]);
        await db.pool.query(`UPDATE notification_preferences SET enabled_at=clock_timestamp()-interval '36 hours'
            WHERE user_id=$1 AND type='bank_income'`, [owner]);
        await (await import("../src/game/base/baseStorage.js")).tickBaseIncome();
        expect((await db.pool.query("SELECT money FROM player_bases WHERE player_id=$1", [owner])).rows[0].money).toBe(1030);
        expect((await db.pool.query("SELECT message FROM notifications WHERE user_id=$1 AND title='Bank income'", [owner])).rows)
            .toEqual([{ message: "Your bank generated $20 since notifications were enabled; $30 was credited in total." }]);
    });
});
