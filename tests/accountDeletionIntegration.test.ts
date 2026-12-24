import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

const databaseUrl = process.env.TEST_POSTGRES_URL;
const web = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("../src/web/auth.js", async importOriginal => ({
    ...await importOriginal<typeof import("../src/web/auth.js")>(), loadSession: web.session,
}));

const gone = "111111111111111111";
const rival = "222222222222222222";
const developer = "333333333333333333";
const goneName = "Goodbye Gwen";
const untouched = new Set([
    "bot_shop_resale_contribution_migrations", "bot_shop_resale_stock", "bot_shop_state", "bot_shop_stock", "companion_catalog",
    "companion_migrations", "debug_settings", "guild_level_rewards", "guild_level_settings", "house_learns_pool",
    "item_circulation_history", "item_circulation_samples", "item_price_history", "item_price_samples",
    "item_probability_block_copies", "item_probability_blocks", "item_recent_scavenge_scores", "item_scavenge_probability_samples",
    "mall_companions", "notification_default_types", "notification_push_queue", "notification_recipe_ingredients",
    "schema_migrations", "status_daily", "status_monitor", "trade_discord_messages", "weekly_recaps",
    "casino_lobbies", "casino_lobby_escrow",
]);

describe.skipIf(!databaseUrl)("account deletion on PostgreSQL", () => {
    let db: typeof import("../src/core/database.js");
    let deletion: typeof import("../src/game/players/accountDeletion.js");
    let tick: typeof import("../src/game/players/deleteAccount.js").tickAccountDeletions;
    let mall: typeof import("../src/game/economy/mallCompanions.js");
    let shop: typeof import("../src/game/economy/botShop.js");
    let trades: typeof import("../src/game/economy/tradeStorage.js");
    let auctions: typeof import("../src/game/economy/auctionStorage.js");
    let duels: typeof import("../src/game/companions/companionDuelStorage.js");
    let instances: typeof import("../src/game/companions/companionInstances.js");
    let Player: typeof import("../src/classes/Player.js").default;
    let server: Server;
    let url: string;

    const sql = async <T extends object>(text: string, values: unknown[] = []) => (await db.pool.query<T>(text, values)).rows;
    const clean = () => sql(`TRUNCATE players, account_deletion_requests, casino_bets, casino_lobbies, casino_lobby_escrow, companion_events,
        companion_encounters, companion_channel_state, bot_shop_purchases, bot_shop_resale_stock, bot_shop_alerts, guild_level_players, guild_level_rewards,
        user_preferences, profile_card_art, player_recipe_pins, player_sale_protections, notification_recipe_state, asset_acquisitions, beta_testers,
        notifications, notification_push_subscriptions, notification_preferences, notification_preference_users, notification_timers, player_votes,
        vote_events, player_vote_crates, ops_push_subscriptions, ops_events, casino_cashback, player_daily_worth, house_learns_profiles CASCADE`);
    const addPlayer = (id: string, name: string, balance = 100_000) =>
        sql("INSERT INTO players (id,data) VALUES ($1,$2)", [id, { name, balance, level: 7, prestige: 1 }]);
    const addCompanion = async (owner: { player?: string; base?: string }, key = "sootsqueak", nickname: string | null = null) => {
        const [{ id }] = await sql<{ id: string }>(
            `INSERT INTO companion_instances (companion_key,player_id,base_player_id,gender,hp,dmg,def,spd,crit,nickname)
             VALUES ($1,$2,$3,'M',10,11,12,13,14,$4) RETURNING id::text`, [key, owner.player ?? null, owner.base ?? null, nickname]);
        if (owner.player) await sql(`INSERT INTO player_companions (player_id,companion_key,quantity) VALUES ($1,$2,1)
            ON CONFLICT (player_id,companion_key) DO UPDATE SET quantity=player_companions.quantity+1`, [owner.player, key]);
        return id;
    };
    const approve = async (id = gone) => {
        await deletion.requestDeletion(id, null, null);
        const [request] = await sql<{ id: string }>("SELECT id::text FROM account_deletion_requests WHERE player_id=$1 AND status='pending'", [id]);
        await deletion.reviewDeletion(request.id, developer, "approve");
        return request.id;
    };
    const makeDue = () => sql("UPDATE account_deletion_requests SET delete_after=clock_timestamp()-interval '1 second' WHERE status='approved'");
    const remove = async (id = gone) => { await approve(id); await makeDue(); expect(await tick()).toBe(1); };
    const mentions = async (texts: string[]) => {
        const columns = await sql<{ table_name: string; column_name: string }>(
            "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='public' ORDER BY 1,2");
        const found: Record<string, string[]> = {};
        for (const { table_name: table, column_name: column } of columns) {
            const rows = await sql(`SELECT 1 FROM "${table}" WHERE EXISTS (SELECT 1 FROM unnest($1::text[]) t WHERE strpos("${column}"::text,t)>0) LIMIT 1`, [texts]);
            if (rows.length) (found[table] ??= []).push(column);
        }
        return found;
    };

    beforeAll(async () => {
        process.env.POSTGRES_URL = databaseUrl;
        process.env.REDIS_URL = process.env.TEST_REDIS_URL;
        db = await import("../src/core/database.js");
        await db.initDatabase();
        await db.initRedis();
        deletion = await import("../src/game/players/accountDeletion.js");
        ({ tickAccountDeletions: tick } = await import("../src/game/players/deleteAccount.js"));
        mall = await import("../src/game/economy/mallCompanions.js");
        shop = await import("../src/game/economy/botShop.js");
        trades = await import("../src/game/economy/tradeStorage.js");
        auctions = await import("../src/game/economy/auctionStorage.js");
        duels = await import("../src/game/companions/companionDuelStorage.js");
        instances = await import("../src/game/companions/companionInstances.js");
        ({ default: Player } = await import("../src/classes/Player.js"));
        const app = express();
        app.use("/api/account-deletion", (await import("../src/api/routes/accountDeletion.js")).default);
        app.use("/api/players", (await import("../src/api/routes/player.js")).default);
        app.use("/api/bot-shop", (await import("../src/api/routes/botShop.js")).default);
        app.use("/api/casino", express.json(), (await import("../src/api/casino.js")).default);
        server = app.listen(0, "127.0.0.1");
        await new Promise<void>(resolve => server.once("listening", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing test server address");
        url = `http://127.0.0.1:${address.port}/api`;
    });
    afterAll(async () => {
        if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        if (db) await db.disconnect();
    });
    beforeEach(async () => {
        await clean();
        await db.redisClient.flushDb();
        web.session.mockReset().mockResolvedValue({ id: gone, username: "gwen" });
        await addPlayer(gone, goneName);
        await addPlayer(rival, "Rival");
    });

    async function fillEveryTable() {
        const one = (text: string) => sql(text, text.includes("$2") ? [gone, rival] : [gone]);
        const mine = await addCompanion({ player: gone }, "sootsqueak", goneName);
        const equipped = await addCompanion({ player: gone }, "coinling");
        const father = await addCompanion({ base: gone }, "sootsqueak");
        const mother = await addCompanion({ base: gone }, "coinling");
        await sql("UPDATE companion_instances SET gender='F' WHERE id=$1", [mother]);
        const child = await addCompanion({ player: rival }, "coinling");
        await sql("UPDATE companion_instances SET father_id=$2, mother_id=$3 WHERE id=$1", [child, father, mother]);
        await sql("INSERT INTO player_companion_teams (player_id,members) VALUES ($1,$2)", [gone, ["sootsqueak"]]);
        await sql("INSERT INTO companion_team_instances (player_id,slot,instance_id) VALUES ($1,1,$2)", [gone, mine]);
        await sql(`UPDATE players SET data=data||jsonb_build_object('equippedCompanions',jsonb_build_array('coinling'),
            'equippedCompanionInstances',jsonb_build_object('coinling',$2::text)) WHERE id=$1`, [gone, equipped]);
        await one("INSERT INTO player_bases (player_id,money) VALUES ($1,500)");
        await one("INSERT INTO base_items (player_id,item_key,quantity) VALUES ($1,'potato',3)");
        await one("INSERT INTO base_buildings (player_id,slot,kind,ready_at) VALUES ($1,1,'bank',now())");
        await one("INSERT INTO base_farm_fields (player_id,field,seed,ready_at) VALUES ($1,1,'potato',now())");
        await sql("INSERT INTO base_breeding_pairs (player_id,male_id,female_id,processed_at) VALUES ($1,$2,$3,now())", [gone, father, mother]);
        await sql(`INSERT INTO base_eggs (player_id,companion_key,gender,hp,dmg,def,spd,crit,ready_at,father_id,mother_id)
            VALUES ($1,'coinling','F',1,1,1,1,1,now()+interval '1 hour',$2,$3)`, [gone, father, mother]);
        await one("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'potato',4),($1,'retired_item',2)");
        await one("INSERT INTO player_scavenge_state (player_id) VALUES ($1)");
        await one("INSERT INTO player_item_bonuses (player_id,bonus_type,multiplier,expires_at) VALUES ($1,'balance',1.2,now()+interval '1 day')");
        await one("INSERT INTO player_lootboxes (player_id,rarity) VALUES ($1,'Common')");
        await one("INSERT INTO player_lootbox_boosts (player_id,bonus_type,multiplier,duration_minutes) VALUES ($1,'balance',1.2,30)");
        await one("INSERT INTO player_recipe_pins (player_id) VALUES ($1)");
        await one("INSERT INTO player_sale_protections (player_id) VALUES ($1)");
        await one("INSERT INTO notification_recipe_state (player_id,recipe_key,ready) VALUES ($1,'x',true) ON CONFLICT DO NOTHING");
        await one("INSERT INTO asset_acquisitions (kind,asset_key,player_id) VALUES ('item','potato',$1)");
        await one("INSERT INTO player_votes (player_id) VALUES ($1)");
        await one("INSERT INTO vote_events (id,player_id,created_at) VALUES ('vote',$1,now())");
        await one("INSERT INTO player_vote_crates (player_id,streak) VALUES ($1,1)");
        await one(`INSERT INTO player_daily_worth (player_id,day,wallet,items,companions,base_money,base_items,base_companions,total_experience)
            VALUES ($1,'2026-03-03',1,1,1,1,1,1,1)`);
        await one("INSERT INTO bot_shop_alerts (player_id,read_generation) VALUES ($1,1)");
        await one("INSERT INTO bot_shop_purchases (player_id,item_key,quantity,unit_price) VALUES ($1,'potato',1,5)");
        await one("INSERT INTO bot_shop_resale_contributions (player_id,item_key,quantity) VALUES ($1,'potato',2)");
        await one("INSERT INTO casino_bets (user_id,game,bet,payout) VALUES ($1,'plinko',10,500),($2,'plinko',10,20)");
        await one("INSERT INTO casino_cashback (user_id,day,rate) VALUES ($1,'2026-12-01',0.1)");
        await one("INSERT INTO house_learns_profiles (id,data) VALUES ('player:' || $1::text,'{}')");
        await one("INSERT INTO house_learns_matches (id,player_id,wager,state,status,deadline) VALUES ('match',$1,5,'{}','house',now())");
        await one("INSERT INTO guild_level_players (guild_id,user_id) VALUES ('g',$1)");
        await one("WITH r AS (INSERT INTO guild_level_rewards (guild_id,level,role_id) VALUES ('g',1,'r') RETURNING id) INSERT INTO guild_level_role_queue (reward_id,user_id) SELECT id,$1 FROM r");
        await one("INSERT INTO user_preferences (user_id) VALUES ($1)");
        await one("INSERT INTO profile_card_art (user_id) VALUES ($1)");
        await one("INSERT INTO beta_testers (user_id,note) VALUES ($1,'Goodbye Gwen')");
        await one("INSERT INTO notifications (user_id,title,message) VALUES ($1,'Hi','Goodbye Gwen')");
        await one("INSERT INTO notification_push_subscriptions (endpoint,user_id,p256dh,auth) VALUES ('e',$1,'p','a')");
        await one("INSERT INTO ops_push_subscriptions (endpoint,user_id,p256dh,auth) VALUES ('e',$1,'p','a')");
        await one("INSERT INTO notification_timers (user_id,type,event_key,occurrence) VALUES ($1,'scavenge_ready','scavenge',now())");
        await one("INSERT INTO ops_events (source,kind,title,body) VALUES ('api','api_error','Failed','Player ' || $1::text || ' failed')");
        await one("INSERT INTO robbery_cooldowns (player_id) VALUES ($1)");
        await one("INSERT INTO companion_channel_state (channel_id,chance,last_user_id) VALUES ('c',5,$1)");
        await sql("INSERT INTO companion_encounters (id,channel_id,companion_key,expires_at,caught_by) VALUES ($2,'c','coinling',now(),$1)", [gone, randomUUID()]);
        const companionJson = { id: mine, key: "sootsqueak", nickname: goneName };
        const tradeId = randomUUID();
        await sql("INSERT INTO trades (id,inviter,invitee,status,expires_at) VALUES ($3,$1,$2,'completed',now())", [gone, rival, tradeId]);
        await sql(`INSERT INTO trade_assets (trade_id,owner_id,recipient_id,kind,key,quantity,details,status) VALUES
            ($3,$1,$2,'companion','sootsqueak',1,$4,'delivered'),($3,$2,$1,'item','potato',6,'{}','claim'),($3,$2,$1,'money','money',6,'{}','claim')`,
        [gone, rival, tradeId, { name: "Sootsqueak", companion: companionJson }]);
        await sql("INSERT INTO trade_discord_notifications (trade_id,user_id) VALUES ($1,$2)", [tradeId, gone]);
        const auction = async (seller: string, asset: object, winner: string | null) => (await sql<{ id: string }>(
            `INSERT INTO auctions (seller_id,asset,title,description,starting_price,high_bid,high_bidder,ends_at,next_fee_at,daily_fee,status)
             VALUES ($1,$2,'Goodbye Gwen sells','By Goodbye Gwen',5,9,$3,now(),now(),10,'ended') RETURNING id::text`, [seller, asset, winner]))[0].id;
        const sold = { kind: "companion", key: "sootsqueak", name: "Sootsqueak", quantity: 1, details: { companions: [companionJson] } };
        const soldId = await auction(gone, sold, rival);
        await sql("INSERT INTO auction_claims (auction_id,player_id,asset,claimed_at) VALUES ($1,$2,$3,now())", [soldId, rival, sold]);
        await sql("INSERT INTO auction_bids (auction_id,bidder_id,amount) VALUES ($1,$2,9)", [soldId, rival]);
        const wonAsset = { kind: "companion", key: "coinling", name: "Coinling", quantity: 1, details: { companions: [] } };
        const wonId = await auction(rival, wonAsset, gone);
        await sql("UPDATE auctions SET title='Coinling', description='' WHERE id=$1", [wonId]);
        await sql("INSERT INTO auction_claims (auction_id,player_id,asset) VALUES ($1,$2,$3)", [wonId, gone, wonAsset]);
        await sql("INSERT INTO auction_bids (auction_id,bidder_id,amount) VALUES ($1,$2,9)", [wonId, gone]);
        await sql("INSERT INTO companion_instances (companion_key,auction_id,gender,hp,dmg,def,spd,crit) VALUES ('coinling',$1,'F',5,5,5,5,5)", [wonId]);
        await one("INSERT INTO auction_notifications (player_id,message) VALUES ($1,'Goodbye Gwen')");
        const duelId = randomUUID();
        const fighter = (name: string) => ({ key: "sootsqueak", name });
        await sql(`INSERT INTO companion_duels (id,player_one,player_two,wager,state,status,deadline,due_one)
            VALUES ($3,$1,$2,5,$4,'finished',now(),10)`, [gone, rival, duelId, {
            version: 1, round: 2, result: "win", log: [`${goneName} attacks.`], events: [{ messages: [`${goneName} attacks.`] }], botAction: null,
            player: { team: [fighter(goneName)], active: 0 }, bot: { team: [fighter("Buddy")], active: 0 },
        }]);
        await sql("INSERT INTO companion_duel_discord_messages (channel_id,message_id,owner_id,duel_id) VALUES ('c','m',$1,$2)", [gone, duelId]);
        await one("INSERT INTO companion_duel_queue (player_id) VALUES ($1)");
        await sql(`INSERT INTO companion_duel_challenges (id,challenger,challenged,wager,expires_at) VALUES ($3,$1,$2,5,now()-interval '1 hour')`, [gone, rival, randomUUID()]);
        const battle = { version: 1, result: "win", opponent: { id: gone, name: goneName } };
        await sql("INSERT INTO companion_battles (player_id,id,state) VALUES ($1,$2,'{\"result\":\"win\"}'),($3,$4,$5)", [gone, randomUUID(), rival, randomUUID(), battle]);
        await sql("INSERT INTO companion_practice_discord_messages (channel_id,message_id,player_id,battle_id) VALUES ('c','p',$1,$2)", [gone, randomUUID()]);
        await one("INSERT INTO account_deletion_requests (player_id,status,message,reviewed_by) VALUES ($1,'declined','Goodbye Gwen',$1),($2,'declined','No',$1)");
        return { mine, equipped, father, mother, child, tradeId, soldId, wonId, duelId };
    }

    test("removes every trace of the player from the database and Redis", async () => {
        const kept = await fillEveryTable();
        const before = await mentions([gone, goneName]);
        const tables = (await sql<{ name: string }>("SELECT tablename AS name FROM pg_tables WHERE schemaname='public' ORDER BY 1")).map(row => row.name);
        expect(tables.filter(table => !before[table] && !untouched.has(table)), "tables without deletion coverage").toEqual([]);

        const redis = db.redisClient;
        await redis.set(`player:${gone}`, "{}");
        await redis.set(`discord-profile:${gone}`, "{}");
        await redis.set(`painiataro:${gone}`, "{}");
        await redis.set("login-session:mine", JSON.stringify({ id: gone, username: "gwen", discordAccessToken: "secret" }));
        await redis.set("login-session:other", JSON.stringify({ id: rival, username: gone }));
        await redis.zAdd("companion:aura:c", [{ score: 1, value: gone }, { score: 2, value: rival }]);
        await redis.lPush("developer:debug-logs", [JSON.stringify({ message: `Player ${gone}` }), JSON.stringify({ message: "x", userId: gone }), JSON.stringify({ message: "keep" })]);

        await remove();

        expect(await mentions([gone, goneName])).toEqual({});
        expect((await redis.keys("*")).sort()).toEqual(["companion:aura:c", "developer:debug-logs", "login-session:other"]);
        expect(await redis.lRange("developer:debug-logs", 0, -1)).toEqual([JSON.stringify({ message: "keep" })]);
        expect(await redis.zRange("companion:aura:c", 0, -1)).toEqual([rival]);
        const [request] = await sql("SELECT player_id,reason,note,message,status FROM account_deletion_requests WHERE status='completed'");
        expect(request).toEqual({ player_id: null, reason: null, note: null, message: null, status: "completed" });

        const auction = await auctions.auctionDetail(kept.soldId);
        expect(auction).toMatchObject({ seller_name: "Deleted Player", title: "Sootsqueak", description: "" });
        expect((await auctions.auctionDetail(kept.wonId)).bids).toMatchObject([{ bidder_name: "Deleted Player" }]);
        const duel = await duels.getDuel(rival, kept.duelId);
        expect(duel.battle.opponent.name).toBe("Deleted Player");
        expect(await trades.getTrade(rival, kept.tradeId)).toMatchObject({ status: "completed" });
        const family = await instances.getCompanionFamily(kept.child, rival);
        expect(family).toMatchObject({ father: { id: kept.father }, mother: { id: kept.mother } });
        expect((await shop.getBotShopHistory(0)).entries).toMatchObject([{ player_name: "Deleted Player" }]);
        expect((await shop.getBotShopContributions()).contributors.map(entry => entry.name)).toEqual(["Deleted Player"]);

        const stock = await sql("SELECT item_key,quantity::text FROM bot_shop_resale_stock ORDER BY 1");
        expect(stock).toEqual([{ item_key: "potato", quantity: "13" }]);
        const forSale = await sql<{ id: string }>("SELECT instance_id::text AS id FROM mall_companions ORDER BY instance_id");
        expect(forSale).toHaveLength(5);
        expect(forSale.map(row => row.id)).toEqual(expect.arrayContaining([kept.mine, kept.equipped, kept.father, kept.mother]));
        const counts = await sql<{ player_id: string; companion_key: string; quantity: number; copies: number }>(
            `SELECT pc.player_id, pc.companion_key, pc.quantity,
                (SELECT count(*)::int FROM companion_instances i WHERE i.player_id=pc.player_id AND i.companion_key=pc.companion_key) AS copies
             FROM player_companions pc`);
        for (const row of counts) expect(row.quantity).toBe(row.copies);
        expect(await tick()).toBe(0);
    });

    test("keeps circulation the same and hides the stand-in from the game", async () => {
        const { getCompanionCirculation } = await import("../src/game/companions/companionStorage.js");
        const { getItemCirculation } = await import("../src/game/items/itemStorage.js");
        const { calculateNetWorths, recordDailyWorth } = await import("../src/game/players/netWorth.js");
        const { getLeaderboardPage } = await import("../src/game/players/rankings.js");
        const { getAssetHighlights } = await import("../src/game/players/assetHighlights.js");
        await addCompanion({ player: gone });
        await addCompanion({ player: gone }, "coinling");
        await sql("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'potato',9)", [gone]);
        const [companionsBefore, itemsBefore] = [await getCompanionCirculation(), await getItemCirculation()];
        await remove();
        expect(await getCompanionCirculation()).toEqual(companionsBefore);
        expect(await getItemCirculation()).toEqual(itemsBefore);
        const [{ id: standIn }] = await sql<{ id: string }>("SELECT id FROM players WHERE id LIKE 'deleted:%'");
        expect([...(await calculateNetWorths()).keys()]).toEqual([rival]);
        expect(await recordDailyWorth()).toBe(1);
        expect((await getLeaderboardPage(rival, 0)).entries.map(entry => entry.id)).toEqual([rival]);
        expect((await getAssetHighlights("companion", "coinling")).top).toBeNull();
        expect(await duels.searchDuelPlayers(rival, "deleted")).toEqual([]);
        expect((await (await fetch(`${url}/players`)).json() as { id: string }[]).map(player => player.id)).toEqual([rival]);
        expect((await fetch(`${url}/players/${encodeURIComponent(standIn)}`)).status).toBe(404);
        await expect(trades.createTrade(rival, standIn)).rejects.toThrow("not accepting trades");
        await expect(duels.createDuelChallenge(rival, standIn, 0)).rejects.toThrow("not accepting trades");
        await db.initDatabase();
        expect(await sql("SELECT 1 FROM notification_preferences WHERE user_id LIKE 'deleted:%'")).toEqual([]);
    });

    test("two deleted players who traded with each other keep separate stand-ins", async () => {
        await sql("INSERT INTO trades (id,inviter,invitee,status,expires_at) VALUES ($1,$2,$3,'completed',now())", [randomUUID(), gone, rival]);
        await remove();
        await remove(rival);
        const [trade] = await sql<{ inviter: string; invitee: string }>("SELECT inviter,invitee FROM trades");
        expect(trade.inviter).toMatch(/^deleted:/);
        expect(trade.invitee).toMatch(/^deleted:/);
        expect(trade.inviter).not.toBe(trade.invitee);
        expect(await mentions([gone, rival])).toEqual({});
    });

    const openThings: [string, string, () => Promise<unknown>, () => Promise<unknown>][] = [
        ["a trade", "trades", () => sql("INSERT INTO trades (id,inviter,invitee,expires_at) VALUES ($1,$2,$3,now()+interval '1 hour')", [randomUUID(), rival, gone]),
            () => sql("UPDATE trades SET status='cancelled'")],
        ["an own auction", "auctions", () => sql(`INSERT INTO auctions (seller_id,asset,title,description,starting_price,ends_at,next_fee_at,daily_fee)
            VALUES ($1,'{}','x','',1,now()+interval '1 day',now()+interval '1 day',1)`, [gone]), () => sql("UPDATE auctions SET status='ended'")],
        ["a leading bid", "auctions", () => sql(`INSERT INTO auctions (seller_id,asset,title,description,starting_price,high_bid,high_bidder,ends_at,next_fee_at,daily_fee)
            VALUES ($1,'{}','x','',1,5,$2,now()+interval '1 day',now()+interval '1 day',1)`, [rival, gone]), () => sql("UPDATE auctions SET status='ended'")],
        ["a duel", "bets", () => sql("INSERT INTO companion_duels (id,player_one,player_two,wager,state,status,deadline) VALUES ($1,$2,$3,0,'{}','active',now()+interval '1 hour')", [randomUUID(), rival, gone]),
            () => sql("UPDATE companion_duels SET status='finished'")],
        ["a challenge", "bets", () => sql("INSERT INTO companion_duel_challenges (id,challenger,challenged,wager) VALUES ($1,$2,$3,0)", [randomUUID(), gone, rival]),
            () => sql("DELETE FROM companion_duel_challenges")],
        ["a House Learns match", "bets", () => sql("INSERT INTO house_learns_matches (id,player_id,wager,state,status,deadline) VALUES ($2,$1,1,'{}','active',now())", [gone, randomUUID()]),
            () => sql("UPDATE house_learns_matches SET status='house'")],
        ["a casino table", "bets", () => sql("INSERT INTO casino_lobbies (id,data) VALUES ('l',$1)", [{ status: "playing", members: [{ id: gone, left: false }] }]),
            () => sql("DELETE FROM casino_lobbies")],
        ["a table entry being saved", "bets", () => sql("INSERT INTO casino_lobby_escrow (lobby_id,user_id,amount) VALUES ('l',$1,5)", [gone]),
            () => sql("DELETE FROM casino_lobby_escrow")],
        ["a Blackjack hand", "bets", () => db.redisClient.set(`blackjack:${gone}`, "{}"), () => db.redisClient.del(`blackjack:${gone}`)],
    ];
    test.each(openThings)("waits for %s when sending, approving and deleting", async (_name, label, open, close) => {
        await open();
        await expect(deletion.requestDeletion(gone, null, null)).rejects.toMatchObject({ status: 409, message: `Finish these first: ${label}.` });
        await close();
        await deletion.requestDeletion(gone, "privacy", "Bye");
        const [{ id }] = await sql<{ id: string }>("SELECT id::text FROM account_deletion_requests");
        await open();
        await expect(deletion.reviewDeletion(id, developer, "approve")).rejects.toMatchObject({ status: 409 });
        await close();
        await deletion.reviewDeletion(id, developer, "approve");
        await makeDue();
        await open();
        expect(await tick()).toBe(0);
        expect(await tick()).toBe(0);
        expect(await sql("SELECT kind FROM ops_events WHERE kind='deletion_blocked'")).toHaveLength(1);
        expect(await Player.findById(gone)).not.toBeNull();
        await close();
        expect(await tick()).toBe(1);
        expect(await Player.findById(gone)).toBeNull();
    });

    test("does not delete before the 7 days are over, or after a cancel, decline or stop", async () => {
        const id = await approve();
        const [{ days }] = await sql<{ days: number }>("SELECT round(extract(epoch FROM delete_after-now())/86400)::int AS days FROM account_deletion_requests");
        expect(days).toBe(7);
        expect(await tick()).toBe(0);
        await deletion.cancelDeletion(gone);
        await expect(deletion.reviewDeletion(id, developer, "approve")).rejects.toMatchObject({ status: 409 });
        expect(await deletion.getDeletionRequest(gone)).toBeNull();
        const second = await approve();
        await deletion.reviewDeletion(second, developer, "decline", "Talk to us first");
        expect(await deletion.getDeletionRequest(gone)).toMatchObject({ status: "declined", message: "Talk to us first" });
        await sql("UPDATE account_deletion_requests SET delete_after=now()-interval '1 day'");
        expect(await tick()).toBe(0);
        expect(await Player.findById(gone)).not.toBeNull();
        expect((await sql<{ title: string }>("SELECT title FROM notifications WHERE user_id=$1 ORDER BY id", [gone])).map(row => row.title))
            .toEqual(["Account deletion approved", "Account deletion approved", "Account deletion stopped"]);
    });

    test("an approved player can finish the week but start no new deals", async () => {
        for (const id of [gone, rival]) {
            const companion = await addCompanion({ player: id });
            await sql("INSERT INTO player_companion_teams (player_id,members) VALUES ($1,$2)", [id, ["sootsqueak"]]);
            await sql("INSERT INTO companion_team_instances (player_id,slot,instance_id) VALUES ($1,1,$2)", [id, companion]);
            await sql("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'potato',5)", [id]);
        }
        const listing = { kind: "item" as const, key: "potato", quantity: 1, title: "Potato", description: "", price: 10, hours: 24 };
        const { id: other } = await auctions.createAuction(rival, listing);
        await approve();
        const own = "scheduled for deletion";
        const theirs = "This player is not accepting trades or battles.";
        await expect(trades.createTrade(gone, rival)).rejects.toThrow(own);
        await expect(trades.createTrade(rival, gone)).rejects.toThrow(theirs);
        await expect(auctions.createAuction(gone, listing)).rejects.toThrow(own);
        await expect(auctions.bidAuction(other, gone, 100)).rejects.toThrow(own);
        await expect(duels.createDuelChallenge(gone, rival, 0)).rejects.toThrow(own);
        await expect(duels.createDuelChallenge(rival, gone, 0)).rejects.toThrow(theirs);
        await expect(duels.joinDuelQueue(gone)).rejects.toThrow(own);
        const post = (path: string) => fetch(`${url}/casino${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{\"bet\":10}" });
        for (const path of ["/blackjack/deal", "/lobbies", "/house-learns/start"]) {
            const response = await post(path);
            expect(response.status).toBe(409);
            expect((await response.json()).error).toContain(own);
        }
        const player = (await Player.findById(gone))!;
        expect(player.balance).toBe(100_000);
        await player.addBalance(5).save();
        await deletion.cancelDeletion(gone);
        await trades.createTrade(gone, rival);
    });

    test("progress loaded before the deletion does not bring the account back", async () => {
        const stale = (await Player.findById(gone))!;
        await remove();
        await expect(stale.addBalance(5).save()).rejects.toThrow("changed since it was loaded");
        expect(await sql("SELECT 1 FROM players WHERE id=$1", [gone])).toEqual([]);
    });

    test("finishes the Redis cleanup later when it fails the first time", async () => {
        await db.redisClient.set("login-session:mine", JSON.stringify({ id: gone }));
        await approve();
        await makeDue();
        const failure = vi.spyOn(db.redisClient, "del").mockRejectedValueOnce(new Error("Redis is away"));
        await expect(tick()).rejects.toThrow("Redis is away");
        failure.mockRestore();
        expect(await db.redisClient.exists("login-session:mine")).toBe(1);
        expect(await tick()).toBe(0);
        expect(await db.redisClient.exists("login-session:mine")).toBe(0);
        expect(await sql("SELECT player_id,status FROM account_deletion_requests")).toEqual([{ player_id: null, status: "completed" }]);
    });

    test("sells a companion once, keeping its traits, and checks price and money", async () => {
        const id = await addCompanion({ player: gone }, "coinling", goneName);
        await addCompanion({ player: gone }, "sootsqueak");
        await addPlayer(developer, "Poor", 0);
        await remove();
        const listed = await mall.listMallCompanions(0);
        expect(listed).toMatchObject({ available: true, hasMore: false });
        expect((await mall.listMallCompanions(0, "COINL")).companions.map(entry => entry.id)).toEqual([id]);
        expect((await mall.listMallCompanions(0, "", "Eternal")).companions).toEqual([]);
        const offer = listed.companions.find(entry => entry.id === id)!;
        expect(offer).toMatchObject({ gender: "M", totalPotential: 60, potential: { HP: 10, DMG: 11, DEF: 12, SPD: 13, CRIT: 14 } });
        await expect(mall.buyMallCompanion(rival, id, offer.price + 1)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("price has changed") });
        await expect(mall.buyMallCompanion(developer, id, offer.price)).rejects.toMatchObject({ status: 409, message: "Not enough balance." });
        await addPlayer("444444444444444444", "Fast");
        const results = await Promise.allSettled([mall.buyMallCompanion(rival, id, offer.price), mall.buyMallCompanion("444444444444444444", id, offer.price)]);
        expect(results.map(result => result.status).sort()).toEqual(["fulfilled", "rejected"]);
        expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { status: 409 } });
        const [owned] = await sql<{ player_id: string; nickname: string | null; hp: number }>("SELECT player_id,nickname,hp FROM companion_instances WHERE id=$1", [id]);
        expect(owned).toMatchObject({ nickname: null, hp: 10 });
        expect([rival, "444444444444444444"]).toContain(owned.player_id);
        expect(await sql("SELECT player_id FROM player_companions WHERE companion_key='coinling'")).toEqual([{ player_id: owned.player_id }]);
        expect((await Player.findById(owned.player_id))!.balance).toBe(100_000 - offer.price);
        expect((await mall.listMallCompanions(0)).companions).toHaveLength(1);
    });

    test("the website only accepts a confirmed request and shows players their own", async () => {
        const send = (method: string, body: object = {}) => fetch(`${url}/account-deletion`, {
            method, headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" }, body: JSON.stringify(body),
        });
        const valid = { reason: "privacy", note: " Please ", understood: true, confirmation: "DELETE" };
        for (const wrong of [{ understood: false }, { confirmation: "delete" }, { reason: "nonsense" }, { note: "x".repeat(501) }]) {
            expect((await send("POST", { ...valid, ...wrong })).status).toBe(400);
        }
        expect((await send("POST", valid)).status).toBe(201);
        expect((await send("POST", valid)).status).toBe(409);
        expect(await deletion.listDeletionRequests()).toMatchObject([{ playerId: gone, name: goneName, reason: "privacy", note: "Please", status: "pending", blockers: { clear: true } }]);
        const [event] = await sql<{ title: string; body: string }>("SELECT title,body FROM ops_events WHERE kind='deletion_request'");
        expect(JSON.stringify(event)).not.toMatch(new RegExp(`${gone}|${goneName}|privacy|Please`));
        expect(await (await fetch(`${url}/account-deletion`)).json()).toMatchObject({ request: { status: "pending" }, blockers: { clear: true } });
        web.session.mockResolvedValue({ id: rival, username: "rival" });
        expect(await (await fetch(`${url}/account-deletion`)).json()).toMatchObject({ request: null });
        expect((await send("DELETE")).status).toBe(404);
        web.session.mockResolvedValue(null);
        expect((await fetch(`${url}/account-deletion`)).status).toBe(401);
        expect((await send("POST", valid)).status).toBe(401);
        web.session.mockResolvedValue({ id: gone, username: "gwen" });
        expect((await send("DELETE")).status).toBe(200);
    });
});
