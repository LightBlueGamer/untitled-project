import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

const databaseUrl = process.env.BASE_TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)("base buildings on PostgreSQL", () => {
    let db: typeof import("../src/core/database.js");
    let base: typeof import("../src/game/base/baseStorage.js");
    const users: string[] = [];
    async function player(wallet = 100_000, vault = 50_000) {
        const id = `build-${randomUUID()}`;
        users.push(id);
        await db.pool.query("INSERT INTO players (id,data) VALUES ($1,$2::jsonb)", [id, JSON.stringify({ balance: wallet })]);
        await db.pool.query("INSERT INTO player_bases (player_id,money) VALUES ($1,$2)", [id, vault]);
        return id;
    }
    async function finish(user: string, slot: number) {
        await db.pool.query("UPDATE base_buildings SET ready_at=clock_timestamp()-interval '1 minute' WHERE player_id=$1 AND slot=$2", [user, slot]);
    }
    beforeAll(async () => {
        process.env.POSTGRES_URL = databaseUrl;
        process.env.REDIS_URL = "redis://127.0.0.1:19865";
        db = await import("../src/core/database.js");
        base = await import("../src/game/base/baseStorage.js");
        const { default: Player } = await import("../src/classes/Player.js");
        vi.spyOn(Player, "invalidate").mockResolvedValue();
        await db.initDatabase();
    });
    afterAll(async () => {
        if (db) {
            await db.pool.query("DELETE FROM base_buildings WHERE player_id=ANY($1::text[])", [users]);
            await db.pool.query("DELETE FROM base_items WHERE player_id=ANY($1::text[])", [users]);
            await db.pool.query("DELETE FROM companion_instances WHERE base_player_id=ANY($1::text[]) OR player_id=ANY($1::text[])", [users]);
            await db.pool.query("DELETE FROM player_companions WHERE player_id=ANY($1::text[])", [users]);
            await db.pool.query("DELETE FROM player_items WHERE player_id=ANY($1::text[])", [users]);
            await db.pool.query("DELETE FROM player_bases WHERE player_id=ANY($1::text[])", [users]);
            await db.pool.query("DELETE FROM players WHERE id=ANY($1::text[])", [users]);
            await db.disconnect();
        }
        vi.restoreAllMocks();
    });

    test("charges the vault once, enforces slots and uniqueness, and persists construction", async () => {
        const id = await player();
        const attempts = await Promise.allSettled([
            base.changeBaseBuilding(id, "build", 1, "storage"),
            base.changeBaseBuilding(id, "build", 1, "storage"),
        ]);
        expect(attempts.filter(result => result.status === "fulfilled")).toHaveLength(1);
        let state = await base.getBase(id);
        expect(state.base.money).toBe(38_000);
        expect(state.player.money).toBe(100_000);
        expect(state.limits.items).toBe(50);
        expect(state.buildings).toMatchObject([{ slot: 1, kind: "storage", complete: false }]);
        const remaining = Date.parse(state.buildings[0].readyAt) - Date.parse(state.serverNow);
        expect(remaining).toBeGreaterThan(0);
        expect(remaining).toBeLessThanOrEqual(10 * 60_000);
        await expect(base.changeBaseBuilding(id, "build", 2, "storage")).rejects.toThrow("already have");
        await expect(base.changeBaseBuilding(id, "build", 4, "storage")).rejects.toThrow("Invalid");
        await base.changeBaseBuilding(id, "build", 2, "vault");
        await expect(base.changeBaseBuilding(id, "build", 2, "barn")).rejects.toThrow("occupied");
        await db.initDatabase();
        await finish(id, 1);
        await finish(id, 2);
        state = await base.getBase(id);
        expect(state.limits).toEqual({ items: 70, money: 60_000, companions: 5 });
        expect(state.buildings.every(building => building.complete)).toBe(true);
    });

    test("deducts only from base and cancels construction without refund", async () => {
        const id = await player(100_000, 11_999);
        await expect(base.changeBaseBuilding(id, "build", 1, "storage")).rejects.toThrow("base vault");
        await base.transferBase(id, { direction: "deposit", kind: "money", key: "", quantity: 1 });
        await base.changeBaseBuilding(id, "build", 1, "storage");
        await base.changeBaseBuilding(id, "demolish", 1, "storage");
        expect((await base.getBase(id)).base.money).toBe(0);
        await expect(base.changeBaseBuilding(id, "demolish", 1, "storage")).rejects.toThrow("changed");
    });

    test("hatchery occupies a plot without adding capacity bonuses", async () => {
        const id = await player();
        await base.changeBaseBuilding(id, "build", 1, "hatchery");
        await finish(id, 1);
        const state = await base.getBase(id);
        expect(state.buildings).toMatchObject([{ kind: "hatchery", complete: true }]);
        expect(state.limits).toEqual({ items: 50, money: 50_000, companions: 5 });
        expect(state.buildingOptions.hatchery.description).toContain("two eggs");
    });

    test("capacity is usable only after completion and demolition cannot strand items or money", async () => {
        const id = await player();
        await base.changeBaseBuilding(id, "build", 1, "storage");
        await base.changeBaseBuilding(id, "build", 2, "vault");
        await db.pool.query("INSERT INTO base_items (player_id,item_key,quantity) VALUES ($1,'wild_berries',50)", [id]);
        await db.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'wild_berries',20)", [id]);
        await expect(base.transferBase(id, { direction: "deposit", kind: "item", key: "wild_berries", quantity: 1 })).rejects.toThrow("base item space");
        await finish(id, 1);
        await finish(id, 2);
        await base.transferBase(id, { direction: "deposit", kind: "item", key: "wild_berries", quantity: 20 });
        await expect(base.changeBaseBuilding(id, "demolish", 1, "storage")).rejects.toThrow("remaining base capacity");
        await db.pool.query("UPDATE base_items SET quantity=50 WHERE player_id=$1", [id]);
        await base.changeBaseBuilding(id, "demolish", 1, "storage");
        await base.transferBase(id, { direction: "deposit", kind: "money", key: "", quantity: 37_000 });
        expect((await base.getBase(id)).base.money).toBe(60_000);
        await expect(base.changeBaseBuilding(id, "demolish", 2, "vault")).rejects.toThrow("remaining base capacity");
        await base.transferBase(id, { direction: "withdraw", kind: "money", key: "", quantity: 10_000 });
        await base.changeBaseBuilding(id, "demolish", 2, "vault");
        expect((await base.getBase(id)).limits.money).toBe(50_000);
    });

    test("barn increases capacity and cannot be demolished while companions exceed the base limit", async () => {
        const id = await player();
        await base.changeBaseBuilding(id, "build", 1, "barn");
        await finish(id, 1);
        expect((await base.getBase(id)).limits.companions).toBe(7);
        await db.pool.query(`INSERT INTO companion_instances (companion_key,base_player_id,gender,hp,dmg,def,spd,crit)
            SELECT 'sootsqueak',$1,'M',1,1,1,1,1 FROM generate_series(1,5)`, [id]);
        await db.pool.query("INSERT INTO player_companions (player_id,companion_key,quantity) VALUES ($1,'sootsqueak',3)", [id]);
        const copies = await db.pool.query<{ id: string }>(`INSERT INTO companion_instances (companion_key,player_id,gender,hp,dmg,def,spd,crit)
            SELECT 'sootsqueak',$1,'M',1,1,1,1,1 FROM generate_series(1,3) RETURNING id::text`, [id]);
        for (const copy of copies.rows.slice(0, 2)) {
            await base.transferBase(id, { direction: "deposit", kind: "companion", key: copy.id, quantity: 1 });
        }
        await expect(base.transferBase(id, { direction: "deposit", kind: "companion", key: copies.rows[2].id, quantity: 1 })).rejects.toThrow("capacity");
        await expect(base.changeBaseBuilding(id, "demolish", 1, "barn")).rejects.toThrow("remaining base capacity");
        await db.pool.query("DELETE FROM companion_instances WHERE id IN (SELECT id FROM companion_instances WHERE base_player_id=$1 ORDER BY id LIMIT 2)", [id]);
        await base.changeBaseBuilding(id, "demolish", 1, "barn");
        expect((await base.getBase(id)).limits.companions).toBe(5);
    });

    test("bank settles completed offline days once, compounds and honors vault completion timing", async () => {
        const id = await player();
        await base.changeBaseBuilding(id, "build", 1, "bank");
        await base.changeBaseBuilding(id, "build", 2, "vault");
        expect((await base.getBase(id)).base.money).toBe(15_000);
        await db.pool.query("UPDATE player_bases SET money=50000 WHERE player_id=$1", [id]);
        await db.pool.query(`UPDATE base_buildings SET ready_at=clock_timestamp()-interval '3 days',
            last_paid_at=clock_timestamp()-interval '3 days' WHERE player_id=$1 AND kind='bank'`, [id]);
        await db.pool.query("UPDATE base_buildings SET ready_at=clock_timestamp()-interval '36 hours' WHERE player_id=$1 AND kind='vault'", [id]);
        expect((await base.getBase(id)).base.money).toBe(51_005);
        expect((await base.getBase(id)).base.money).toBe(51_005);
        await db.pool.query("UPDATE base_buildings SET ready_at=clock_timestamp()-interval '10001 days' WHERE player_id=$1 AND kind='vault'", [id]);
        await db.pool.query("UPDATE base_buildings SET last_paid_at=clock_timestamp()-interval '10000 days' WHERE player_id=$1 AND kind='bank'", [id]);
        expect((await base.getBase(id)).base.money).toBe(60_000);
        await base.transferBase(id, { direction: "withdraw", kind: "money", key: "", quantity: 1_000 });
        expect((await base.getBase(id)).base.money).toBe(59_000);
    });

    test("settles past bank days before a deposit and never earns retroactively on new funds", async () => {
        const id = await player();
        await base.changeBaseBuilding(id, "build", 1, "bank");
        await db.pool.query("UPDATE player_bases SET money=99 WHERE player_id=$1", [id]);
        await db.pool.query(`UPDATE base_buildings SET ready_at=clock_timestamp()-interval '4 days',
            last_paid_at=clock_timestamp()-interval '3 days' WHERE player_id=$1 AND kind='bank'`, [id]);
        await base.transferBase(id, { direction: "deposit", kind: "money", key: "", quantity: 901 });
        expect((await base.getBase(id)).base.money).toBe(1000);
        await db.pool.query("UPDATE base_buildings SET last_paid_at=last_paid_at-interval '2 days' WHERE player_id=$1 AND kind='bank'", [id]);
        expect((await base.getBase(id)).base.money).toBe(1020);
    });
});
