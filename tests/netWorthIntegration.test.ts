import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";

const databaseUrl = process.env.TEST_POSTGRES_URL;
describe.skipIf(!databaseUrl)("net worth and weekly recaps PostgreSQL", () => {
    let db: typeof import("../src/core/database.js");
    let worth: typeof import("../src/game/players/netWorth.js");
    let recap: typeof import("../src/game/players/weeklyRecap.js");
    const monday = new Date("2026-01-12T00:05:00Z");

    beforeAll(async () => {
        process.env.POSTGRES_URL = databaseUrl;
        process.env.REDIS_URL = "redis://127.0.0.1:1";
        db = await import("../src/core/database.js");
        worth = await import("../src/game/players/netWorth.js");
        recap = await import("../src/game/players/weeklyRecap.js");
        await db.initDatabase();
        await db.pool.query("INSERT INTO players (id,data) VALUES ('1',$1),('2',$2),('3','{}')", [
            { name: "One", balance: 500, experience: 5, totalExperience: 900 }, { name: "Two", balance: 40, experience: 7 }]);
        await db.pool.query("INSERT INTO player_items VALUES ('1','iron_ore',3),('1','retired_item',9)");
        await db.pool.query("INSERT INTO base_items (player_id,item_key,quantity) VALUES ('1','iron_ore',2)");
        await db.pool.query("INSERT INTO player_bases (player_id,money) VALUES ('1',1000) ON CONFLICT (player_id) DO UPDATE SET money=1000");
        await db.pool.query(`INSERT INTO companion_instances (companion_key,player_id,base_player_id,gender,hp,dmg,def,spd,crit)
            VALUES ('mossprout','1',NULL,'M',1,1,1,1,1),('mossprout',NULL,'1','F',31,31,31,31,31)`);
    });
    afterAll(async () => { await db.pool.end(); });
    beforeEach(async () => { await db.pool.query("TRUNCATE player_daily_worth, weekly_recaps, notifications CASCADE"); });

    const day = (player: string, date: string, wallet: number, experience: number, base = 0) => db.pool.query(
        `INSERT INTO player_daily_worth (player_id,day,wallet,items,companions,base_money,base_items,base_companions,total_experience)
         VALUES ($1,$2,$3,10,0,$5,0,0,$4)`, [player, date, wallet, experience, base]);
    const inbox = async () => (await db.pool.query("SELECT user_id,title,message FROM notifications ORDER BY user_id")).rows;

    test("adds up belongings and keeps the base private", async () => {
        const { itemPrices } = await import("../src/game/items/itemPricing.js");
        const { getItemCirculation } = await import("../src/game/items/itemStorage.js");
        const ore = itemPrices(await getItemCirculation()).get("iron_ore")!;
        const owner = await worth.getNetWorthProfile("1", true);
        expect(owner).toEqual({ total: 525 + 3 * ore, wallet: 500, items: 3 * ore, companions: 25, base: 1125 + 2 * ore, history: [] });
        expect(await worth.getNetWorthProfile("1", false)).toEqual({ ...owner, base: null });
        expect(await worth.getNetWorthProfile("missing", false)).toBeNull();
        expect((await worth.getPublicNetWorths()).get("1")).toBe(owner!.total);
    });

    test("records each player once a day", async () => {
        expect(await worth.recordDailyWorth()).toBe(3);
        expect(await worth.recordDailyWorth()).toBe(0);
        const rows = await db.pool.query("SELECT player_id,total_experience::int AS experience,base_money::int AS base FROM player_daily_worth ORDER BY player_id");
        expect(rows.rows).toEqual([
            { player_id: "1", experience: 900, base: 1000 }, { player_id: "2", experience: 7, base: 0 }, { player_id: "3", experience: 0, base: 0 }]);
        expect((await worth.getNetWorthProfile("1", false))!.history).toHaveLength(1);
    });

    test("sends one recap for the finished week", async () => {
        await day("1", "2026-01-05", 100, 50, 200);
        await day("1", "2026-01-12", 400, 90, 250);
        await day("2", "2026-01-05", 70, 5);
        await day("2", "2026-01-12", 70, 5);
        await day("3", "2026-01-09", 0, 0);
        await day("3", "2026-01-12", 900, 80);
        await db.pool.query(`INSERT INTO casino_bets (user_id,game,bet,payout,created_at) VALUES
            ('1','test',100,40,'2026-01-11T23:59:00Z'),('1','test',100,900,'2026-01-12T00:01:00Z')`);
        await db.pool.query(`INSERT INTO companion_duels (id,player_one,player_two,wager,state,status,deadline,finished_at) VALUES
            (gen_random_uuid(),'2','1',0,'{"result":"loss"}','finished',now(),'2026-01-06T10:00:00Z')`);
        const sent = await Promise.all([recap.sendWeeklyRecaps(monday), recap.sendWeeklyRecaps(monday)]);
        expect(sent.sort()).toEqual([0, 2]);
        expect(await inbox()).toEqual([
            { user_id: "1", title: "Your week: Jan 5 – Jan 11", message: "XP gained: 40. Money: +$350 (now $650). Net worth: +$350 (now $660). Duels: 1 won, 0 lost. Casino: −$60." },
            { user_id: "2", title: "Your week: Jan 5 – Jan 11", message: "XP gained: 0. Money: no change (now $70). Net worth: no change (now $80). Duels: 0 won, 1 lost." },
        ]);
        expect(await recap.sendWeeklyRecaps(new Date("2026-01-18T23:00:00Z"))).toBe(0);
    });

    test("respects the notification setting", async () => {
        await day("1", "2026-01-05", 100, 50);
        await day("1", "2026-01-13", 400, 90);
        const mode = await db.pool.query("SELECT mode FROM notification_preferences WHERE user_id='1' AND type='weekly_recap'");
        expect(mode.rows).toEqual([{ mode: "inbox" }]);
        await db.pool.query("UPDATE notification_preferences SET mode='off' WHERE user_id='1' AND type='weekly_recap'");
        await recap.sendWeeklyRecaps(monday);
        expect(await inbox()).toEqual([]);
    });
});
