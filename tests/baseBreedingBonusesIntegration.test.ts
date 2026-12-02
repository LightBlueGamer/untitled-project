import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { Data } from "../src/classes/Player.js";

const databaseUrl = process.env.BASE_TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)("breeding progression on PostgreSQL", () => {
    let db: typeof import("../src/database.js");
    let base: typeof import("../src/baseStorage.js");
    const users: string[] = [];
    beforeAll(async () => {
        process.env.POSTGRES_URL = databaseUrl;
        process.env.REDIS_URL = "redis://127.0.0.1:19865";
        db = await import("../src/database.js");
        base = await import("../src/baseStorage.js");
        await db.initDatabase();
    });
    afterAll(async () => {
        if (db) {
            for (const table of ["base_breeding_pairs", "base_eggs", "base_buildings", "player_items", "player_scavenge_state"]) {
                await db.pool.query(`DELETE FROM ${table} WHERE player_id=ANY($1::text[])`, [users]);
            }
            await db.pool.query("DELETE FROM companion_instances WHERE base_player_id=ANY($1::text[])", [users]);
            await db.pool.query("DELETE FROM player_bases WHERE player_id=ANY($1::text[])", [users]);
            await db.pool.query("DELETE FROM players WHERE id=ANY($1::text[])", [users]);
            await db.disconnect();
        }
        vi.restoreAllMocks();
    });
    async function player(data: Partial<Data> = {}) {
        const user = `hatch-${randomUUID()}`;
        users.push(user);
        await db.pool.query("INSERT INTO players (id,data) VALUES ($1,$2)", [user, JSON.stringify(data)]);
        await db.pool.query("INSERT INTO base_buildings (player_id,slot,kind,ready_at) VALUES ($1,1,'hatchery',clock_timestamp())", [user]);
        const parents = (await db.pool.query<{ id: string; gender: string }>(
            `INSERT INTO companion_instances (companion_key,base_player_id,gender,hp,dmg,def,spd,crit)
             VALUES ('mossprout',$1,'M',31,31,31,31,31),('mossprout',$1,'F',30,30,30,30,30)
             RETURNING id::text,gender`, [user],
        )).rows;
        return { user, male: parents.find(row => row.gender === "M")!.id, female: parents.find(row => row.gender === "F")!.id };
    }
    async function egg(user: string, hours: number) {
        return (await db.pool.query<{ id: string; ready_at: Date }>(
            `INSERT INTO base_eggs (player_id,companion_key,gender,hp,dmg,def,spd,crit,ready_at)
             VALUES ($1,'mossprout','M',1,1,1,1,1,clock_timestamp()+$2*interval '1 hour')
             RETURNING id::text,ready_at`, [user, hours],
        )).rows[0];
    }
    async function give(user: string, key: string, quantity = 1) {
        await db.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,$2,$3)", [user, key, quantity]);
    }

    test("skills and prestige improve newly scheduled breeding and incubation without rewriting existing eggs", async () => {
        const normal = await player();
        const boosted = await player({
            skills: ["egg_luck", "warm_nest", "selective_breeding"],
            prestigeBreedingChance: 0.05, prestigeHatchDurationMultiplier: 0.9,
        });
        const random = vi.spyOn(Math, "random").mockReturnValue(0.28);
        try {
            for (const fixture of [normal, boosted]) {
                await base.changeBaseBreeding(fixture.user, "assign", fixture.male, fixture.female);
            }
            const schedules = (await db.pool.query<{ player_id: string; delay: number }>(
                `SELECT player_id,EXTRACT(EPOCH FROM (next_egg_at-processed_at))::int AS delay
                 FROM base_breeding_pairs WHERE player_id=ANY($1::text[])`, [[normal.user, boosted.user]],
            )).rows;
            expect(schedules.find(row => row.player_id === normal.user)?.delay).toBe(3600);
            expect(schedules.find(row => row.player_id === boosted.user)?.delay).toBe(1800);
            const due = (await db.pool.query<{ next_egg_at: Date }>(
                `UPDATE base_breeding_pairs SET processed_at=date_trunc('milliseconds',clock_timestamp())-interval '2 seconds',
                 next_egg_at=date_trunc('milliseconds',clock_timestamp())-interval '1 second'
                 WHERE player_id=$1 RETURNING next_egg_at`, [boosted.user],
            )).rows[0].next_egg_at;
            random.mockReturnValue(0.5);
            const state = await base.getBase(boosted.user);
            expect(state.breeding.eggs).toHaveLength(1);
            expect(Date.parse(state.breeding.eggs[0].readyAt) - due.getTime()).toBe(Math.round(85 * 3600000 * 0.81));
            const existing = await egg(normal.user, 10);
            await db.pool.query("UPDATE players SET data=$2 WHERE id=$1",
                [normal.user, JSON.stringify({ skills: ["warm_nest"], prestigeHatchDurationMultiplier: 0.9 })]);
            expect((await base.getBase(normal.user)).breeding.eggs.find(row => row.id === existing.id)?.readyAt)
                .toBe(existing.ready_at.toISOString());
        } finally { random.mockRestore(); }
    });

    test("crystals consume atomically, protect ownership, and hatch immediately when time reaches zero", async () => {
        const { user } = await player();
        const other = await player();
        const target = await egg(user, 10);
        const key = "hatch_crystal_common";
        await give(user, key);
        await expect(base.accelerateBaseEgg(other.user, target.id, key)).rejects.toThrow("no longer");
        await expect(base.accelerateBaseEgg(user, target.id, "hatch_crystal_eternal")).rejects.toThrow("do not have");
        await expect(base.accelerateBaseEgg(user, target.id, "wild_berries")).rejects.toThrow("Hatch Crystal");
        const attempts = await Promise.allSettled([
            base.accelerateBaseEgg(user, target.id, key), base.accelerateBaseEgg(user, target.id, key),
        ]);
        expect(attempts.filter(result => result.status === "fulfilled")).toHaveLength(1);
        let state = await base.getBase(user);
        expect(state.breeding.eggs[0].readyAt).toBe(new Date(target.ready_at.getTime() - 3600000).toISOString());
        expect(state.breeding.hatchItems).toEqual([]);
        await give(user, "hatch_crystal_eternal");
        await base.accelerateBaseEgg(user, target.id, "hatch_crystal_eternal");
        state = await base.getBase(user);
        expect(state.breeding.eggs).toEqual([]);
        expect(state.base.companions).toHaveLength(3);
        expect(state.breeding.hatchItems).toEqual([]);
    });

    test("ready eggs wait for capacity and reject further crystals without consuming them", async () => {
        const { user } = await player();
        await db.pool.query(`INSERT INTO companion_instances (companion_key,base_player_id,gender,hp,dmg,def,spd,crit)
            SELECT 'mossprout',$1,'M',1,1,1,1,1 FROM generate_series(1,3)`, [user]);
        const target = await egg(user, 0.5);
        await give(user, "hatch_crystal_common", 2);
        await base.accelerateBaseEgg(user, target.id, "hatch_crystal_common");
        await expect(base.accelerateBaseEgg(user, target.id, "hatch_crystal_common")).rejects.toThrow("already ready");
        const state = await base.getBase(user);
        expect(Date.parse(state.breeding.eggs[0].readyAt)).toBeLessThanOrEqual(Date.parse(state.serverNow));
        expect(state.breeding.hatchItems).toMatchObject([{ key: "hatch_crystal_common", quantity: 1, hours: 1 }]);
        expect(state.base.companions).toHaveLength(5);
    });

    test("upgrading crystals consumes the preceding tier and its additional material", async () => {
        const { user } = await player();
        const { craftPlayerItem } = await import("../src/itemStorage.js");
        await give(user, "hatch_crystal_common", 2);
        await give(user, "moonleaf", 2);
        expect((await craftPlayerItem(user, "hatch_crystal_uncommon")).status).toBe("crafted");
        const inventory = (await base.getBase(user)).player.items;
        expect(inventory).toMatchObject([{ key: "hatch_crystal_uncommon", quantity: 1 }]);
    });
});
