import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";

const databaseUrl = process.env.BASE_TEST_DATABASE_URL;
test.skipIf(!databaseUrl)("breeding progresses offline, respects capacity and protects parents and eggs", async () => {
    process.env.POSTGRES_URL = databaseUrl;
    process.env.REDIS_URL = "redis://127.0.0.1:19865";
    const db = await import("../src/database.js");
    const base = await import("../src/baseStorage.js");
    const { readBreeding } = await import("../src/baseBreeding.js");
    const { default: Player } = await import("../src/classes/Player.js");
    vi.spyOn(Player, "invalidate").mockResolvedValue();
    const user = `breed-${randomUUID()}`;
    try {
        await db.initDatabase();
        await db.pool.query("INSERT INTO players (id,data) VALUES ($1,'{\"balance\":100000}')", [user]);
        await db.pool.query("INSERT INTO player_bases (player_id,money) VALUES ($1,50000)", [user]);
        const parents = await db.pool.query<{ id: string; gender: string }>(
            `INSERT INTO companion_instances (companion_key,base_player_id,gender,hp,dmg,def,spd,crit)
             VALUES ('mossprout',$1,'M',31,31,31,31,31),('mossprout',$1,'F',30,30,30,30,30)
             RETURNING id::text,gender`, [user],
        );
        const male = parents.rows.find(row => row.gender === "M")!.id;
        const female = parents.rows.find(row => row.gender === "F")!.id;
        await expect(base.changeBaseBreeding(user, "assign", male, female)).rejects.toThrow("hatchery");
        await base.changeBaseBuilding(user, "build", 1, "hatchery");
        await expect(base.changeBaseBreeding(user, "assign", male, female)).rejects.toThrow("hatchery");
        await db.pool.query("UPDATE base_buildings SET ready_at=clock_timestamp()-interval '10 days' WHERE player_id=$1", [user]);
        await expect(base.changeBaseBreeding(user, "assign", female, male)).rejects.toThrow("male and one female");
        const other = (await db.pool.query<{ id: string }>(
            `INSERT INTO companion_instances (companion_key,base_player_id,gender,hp,dmg,def,spd,crit)
             VALUES ('coinling',$1,'M',1,1,1,1,1) RETURNING id::text`, [user],
        )).rows[0].id;
        await expect(base.changeBaseBreeding(user, "assign", other, female)).rejects.toThrow("same available species");
        await db.pool.query("DELETE FROM companion_instances WHERE id=$1", [other]);
        const firstRoll = vi.spyOn(Math, "random").mockReturnValue(0);
        await base.changeBaseBreeding(user, "assign", male, female);
        firstRoll.mockRestore();
        const schedule = (await db.pool.query<{ delay: number }>(
            "SELECT EXTRACT(EPOCH FROM (next_egg_at-processed_at))::int AS delay FROM base_breeding_pairs WHERE player_id=$1", [user],
        )).rows[0];
        expect(schedule.delay).toBe(1800);
        const nextSuccess = (await db.pool.query<{ next_egg_at: Date }>(
            `UPDATE base_breeding_pairs SET next_egg_at=date_trunc('milliseconds',clock_timestamp())+interval '100 minutes'
             WHERE player_id=$1 RETURNING next_egg_at`, [user],
        )).rows[0].next_egg_at;
        const upcoming = await base.getBase(user);
        expect(Date.parse(upcoming.breeding.pair!.nextAttemptAt!)).toBe(nextSuccess.getTime() - 90 * 60_000);
        expect(Date.parse(upcoming.breeding.pair!.nextAttemptAt!) - Date.parse(upcoming.serverNow)).toBeGreaterThan(0);
        expect(upcoming.breeding.pair).not.toHaveProperty("nextEggAt");
        const client = await db.pool.connect();
        try {
            const boundary = nextSuccess.getTime() - 90 * 60_000;
            const before = await readBreeding(client, user, boundary - 1);
            const at = await readBreeding(client, user, boundary);
            expect(Date.parse(before.pair!.nextAttemptAt!)).toBe(boundary);
            expect(Date.parse(at.pair!.nextAttemptAt!)).toBe(boundary + 30 * 60_000);
        } finally {
            client.release();
        }
        await expect(base.transferBase(user, { direction: "withdraw", kind: "companion", key: male, quantity: 1 })).rejects.toThrow("Unassign");
        await expect(base.changeBaseBuilding(user, "demolish", 1, "hatchery")).rejects.toThrow("Unassign");
        for (const [roll, hours] of [[0, 2], [0.5, 85], [1 - Number.EPSILON, 168]]) {
            const due = (await db.pool.query<{ next_egg_at: Date }>(
                `UPDATE base_breeding_pairs SET processed_at=date_trunc('milliseconds',clock_timestamp())-interval '2 seconds',
                 next_egg_at=date_trunc('milliseconds',clock_timestamp())-interval '1 second'
                 WHERE player_id=$1 RETURNING next_egg_at`, [user],
            )).rows[0].next_egg_at;
            const hatchRoll = vi.spyOn(Math, "random").mockReturnValue(roll);
            try {
                const produced = await base.getBase(user);
                expect(produced.breeding.eggs).toHaveLength(1);
                expect(Date.parse(produced.breeding.eggs[0].readyAt) - due.getTime()).toBe(hours * 60 * 60_000);
            } finally {
                hatchRoll.mockRestore();
            }
            await db.pool.query("DELETE FROM base_eggs WHERE player_id=$1", [user]);
        }
        await db.pool.query(`UPDATE base_breeding_pairs SET processed_at=clock_timestamp()-interval '4 days',
            next_egg_at=clock_timestamp()-interval '3 days' WHERE player_id=$1`, [user]);
        const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
        await Promise.all([base.tickBaseBreeding(), base.tickBaseBreeding()]);
        random.mockRestore();
        const state = await base.getBase(user);
        expect(state.breeding.eggs).toHaveLength(2);
        expect(state.breeding.pair?.paused).toBe(true);
        expect(state.breeding.pair?.nextAttemptAt).toBeNull();
        await db.pool.query(`INSERT INTO companion_instances (companion_key,base_player_id,gender,hp,dmg,def,spd,crit)
            SELECT 'mossprout',$1,'M',1,1,1,1,1 FROM generate_series(1,3)`, [user]);
        await db.pool.query("UPDATE base_eggs SET ready_at=clock_timestamp()-interval '1 minute' WHERE player_id=$1", [user]);
        await base.tickBaseBreeding();
        expect((await base.getBase(user)).breeding.eggs).toHaveLength(2);
        const extra = (await db.pool.query<{ id: string }>(
            "SELECT id::text FROM companion_instances WHERE base_player_id=$1 AND id<>ALL($2::bigint[]) ORDER BY id LIMIT 2", [user, [male, female]],
        )).rows;
        await base.transferBase(user, { direction: "withdraw", kind: "companion", key: extra[0].id, quantity: 1 });
        expect((await base.getBase(user)).breeding.eggs).toHaveLength(1);
        await base.changeBaseBreeding(user, "unassign");
        await expect(base.changeBaseBuilding(user, "demolish", 1, "hatchery")).rejects.toThrow("eggs");
        await base.transferBase(user, { direction: "withdraw", kind: "companion", key: extra[1].id, quantity: 1 });
        expect((await base.getBase(user)).breeding.eggs).toHaveLength(0);
        expect((await base.getBase(user)).base.companions).toHaveLength(5);
        const hatched = await db.pool.query<{ hp: number; dmg: number; def: number; spd: number; crit: number }>(
            `SELECT hp,dmg,def,spd,crit FROM companion_instances
             WHERE base_player_id=$1 AND id<>ALL($2::bigint[]) ORDER BY id DESC LIMIT 2`, [user, [male, female]],
        );
        expect(hatched.rows).toHaveLength(2);
        for (const copy of hatched.rows) expect(Object.values(copy).filter(value => value === 30 || value === 31)).toHaveLength(3);
        await base.changeBaseBuilding(user, "demolish", 1, "hatchery");
    } finally {
        await db.pool.query("DELETE FROM base_breeding_pairs WHERE player_id=$1", [user]);
        await db.pool.query("DELETE FROM base_eggs WHERE player_id=$1", [user]);
        await db.pool.query("DELETE FROM base_buildings WHERE player_id=$1", [user]);
        await db.pool.query("DELETE FROM companion_instances WHERE player_id=$1 OR base_player_id=$1", [user]);
        await db.pool.query("DELETE FROM player_companions WHERE player_id=$1", [user]);
        await db.pool.query("DELETE FROM base_items WHERE player_id=$1", [user]);
        await db.pool.query("DELETE FROM player_bases WHERE player_id=$1", [user]);
        await db.pool.query("DELETE FROM players WHERE id=$1", [user]);
        await db.disconnect();
        vi.restoreAllMocks();
    }
}, 30000);
