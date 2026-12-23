import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { randomUUID } from "node:crypto";

const databaseUrl = process.env.BASE_TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)("starter base on PostgreSQL", () => {
    let db: typeof import("../src/core/database.js");
    let base: typeof import("../src/game/base/baseStorage.js");
    const user = `base-${randomUUID()}`;
    const other = `base-${randomUUID()}`;
    beforeAll(async () => {
        process.env.POSTGRES_URL = databaseUrl;
        process.env.REDIS_URL = process.env.BASE_TEST_REDIS_URL ?? "redis://127.0.0.1:19865";
        db = await import("../src/core/database.js");
        base = await import("../src/game/base/baseStorage.js");
        await db.initDatabase();
        await db.initRedis();
        await db.pool.query("INSERT INTO players (id,data) VALUES ($1,$3::jsonb),($2,$3::jsonb)",
            [user, other, JSON.stringify({ balance: 60000 })]);
    });
    afterAll(async () => { if (db) await db.disconnect(); });

    test("money is separate, bounded, and concurrent deposits cannot overflow", async () => {
        expect((await base.getBase(user)).base.money).toBe(0);
        const deposit = { direction: "deposit", kind: "money", key: "", quantity: 30000 } as const;
        const results = await Promise.allSettled([base.transferBase(user, deposit), base.transferBase(user, deposit)]);
        expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
        expect((await base.getBase(user))).toMatchObject({ player: { money: 30000 }, base: { money: 30000 } });
        await base.transferBase(user, { ...deposit, quantity: 20000 });
        await expect(base.transferBase(user, { ...deposit, quantity: 1 })).rejects.toThrow("capacity");
        await base.transferBase(user, { ...deposit, direction: "withdraw", quantity: 50000 });
        expect((await base.getBase(user))).toMatchObject({ player: { money: 60000 }, base: { money: 0 } });
    });

    test("item transfers enforce both capacities and preserve circulation", async () => {
        const { getItemCirculation } = await import("../src/game/items/itemStorage.js");
        await db.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'field_satchel',1),($1,'wild_berries',49)", [user]);
        await db.pool.query("INSERT INTO player_scavenge_state (player_id,equipped_tools) VALUES ($1,ARRAY['field_satchel'])", [user]);
        const before = (await getItemCirculation()).get("wild_berries");
        await base.transferBase(user, { direction: "deposit", kind: "item", key: "field_satchel", quantity: 1 });
        await base.transferBase(user, { direction: "deposit", kind: "item", key: "wild_berries", quantity: 49 });
        expect((await getItemCirculation()).get("wild_berries")).toBe(before);
        expect((await db.pool.query("SELECT equipped_tools FROM player_scavenge_state WHERE player_id=$1", [user])).rows[0].equipped_tools).toEqual([]);
        await base.transferBase(user, { direction: "withdraw", kind: "item", key: "field_satchel", quantity: 1 });
        await db.pool.query("UPDATE player_items SET quantity=2 WHERE player_id=$1 AND item_key='field_satchel'", [user]);
        await db.pool.query("UPDATE player_scavenge_state SET equipped_tools=ARRAY['field_satchel'] WHERE player_id=$1", [user]);
        await db.pool.query("DELETE FROM base_items WHERE player_id=$1 AND item_key='wild_berries'", [user]);
        await base.transferBase(user, { direction: "deposit", kind: "item", key: "field_satchel", quantity: 1 });
        expect((await db.pool.query("SELECT equipped_tools FROM player_scavenge_state WHERE player_id=$1", [user])).rows[0].equipped_tools).toEqual(["field_satchel"]);
        await base.transferBase(user, { direction: "deposit", kind: "item", key: "field_satchel", quantity: 1 });
        expect((await db.pool.query("SELECT equipped_tools FROM player_scavenge_state WHERE player_id=$1", [user])).rows[0].equipped_tools).toEqual([]);
        await db.pool.query("UPDATE base_items SET quantity=1 WHERE player_id=$1 AND item_key='field_satchel'", [user]);
        await db.pool.query("INSERT INTO base_items (player_id,item_key,quantity) VALUES ($1,'wild_berries',49)", [user]);
        await db.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'wild_berries',1)", [user]);
        await expect(base.transferBase(user, { direction: "deposit", kind: "item", key: "wild_berries", quantity: 1 })).rejects.toThrow("base item space");
        await expect(base.transferBase(user, { direction: "withdraw", kind: "item", key: "wild_berries", quantity: 10 })).rejects.toThrow("backpack space");
        await base.transferBase(user, { direction: "withdraw", kind: "item", key: "wild_berries", quantity: 9 });
        expect((await base.getBase(user)).base.items.find(item => item.key === "wild_berries")?.quantity).toBe(40);
    });

    test("stores actual equipped team companions, preserves traits and circulation, and enforces ownership and limit", async () => {
        const { obtainCompanion, equipCompanion, getCompanionCirculation } = await import("../src/game/companions/companionStorage.js");
        const { changeCompanionTeam, getIndividualCompanionTeam } = await import("../src/game/companions/teamStorage.js");
        for (let i = 0; i < 6; i++) await obtainCompanion(user, "sootsqueak");
        const copies = (await base.getBase(user)).player.companions;
        const selected = copies[0];
        await equipCompanion(user, selected.key, undefined, selected.id);
        await changeCompanionTeam(user, { action: "add", key: selected.key, instanceId: selected.id });
        await changeCompanionTeam(user, { action: "add", key: copies[1].key, instanceId: copies[1].id });
        const before = (await getCompanionCirculation()).find(entry => entry.key === "sootsqueak")?.quantity;
        await expect(base.transferBase(other, { direction: "deposit", kind: "companion", key: selected.id, quantity: 1 })).rejects.toThrow("not found");
        await base.transferBase(user, { direction: "deposit", kind: "companion", key: selected.id, quantity: 1 });
        expect((await getIndividualCompanionTeam(user)).map(copy => copy.id)).toEqual([copies[1].id]);
        for (const copy of copies.slice(1, 5)) await base.transferBase(user, { direction: "deposit", kind: "companion", key: copy.id, quantity: 1 });
        await expect(base.transferBase(user, { direction: "deposit", kind: "companion", key: copies[5].id, quantity: 1 })).rejects.toThrow("capacity");
        expect(await getIndividualCompanionTeam(user)).toEqual([]);
        expect((await db.pool.query("SELECT data->'equippedCompanions' AS equipped FROM players WHERE id=$1", [user])).rows[0].equipped).toEqual([]);
        expect((await getCompanionCirculation()).find(entry => entry.key === "sootsqueak")?.quantity).toBe(before);
        await db.initDatabase();
        expect((await base.getBase(user)).base.companions.find(copy => copy.id === selected.id)).toEqual(selected);
        await base.transferBase(user, { direction: "withdraw", kind: "companion", key: selected.id, quantity: 1 });
        expect((await base.getBase(user)).player.companions.find(copy => copy.id === selected.id)).toEqual(selected);
        expect((await getCompanionCirculation()).find(entry => entry.key === "sootsqueak")?.quantity).toBe(before);
    });

    test("active battles prevent storing companions until they finish", async () => {
        const { changeCompanionTeam } = await import("../src/game/companions/teamStorage.js");
        const { startBattle, updateBattle } = await import("../src/game/companions/companionBattleStorage.js");
        const copy = (await base.getBase(user)).player.companions[0];
        await changeCompanionTeam(user, { action: "add", key: copy.key, instanceId: copy.id });
        const battle = await startBattle(user);
        const transfer = { direction: "deposit", kind: "companion", key: copy.id, quantity: 1 } as const;
        await expect(base.transferBase(user, transfer)).rejects.toThrow("current battle");
        await updateBattle(user, battle.id, battle.revision, "forfeit");
        await base.transferBase(user, transfer);
    });
});
