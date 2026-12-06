import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";

const databaseUrl = process.env.BASE_TEST_DATABASE_URL;
test.skipIf(!databaseUrl)("manual breeding spends feed, enforces cooldown and pregnancy, and records parents", async () => {
    process.env.POSTGRES_URL = databaseUrl;
    process.env.REDIS_URL = "redis://127.0.0.1:19865";
    const db = await import("../src/core/database.js");
    const base = await import("../src/game/base/baseStorage.js");
    const { default: Player } = await import("../src/classes/Player.js");
    vi.spyOn(Player, "invalidate").mockResolvedValue();
    const user = `breed-${randomUUID()}`;
    try {
        await db.initDatabase();
        await db.pool.query("INSERT INTO players (id,data) VALUES ($1,'{\"balance\":100000}')", [user]);
        await db.pool.query("INSERT INTO player_bases (player_id,money,feed) VALUES ($1,50000,6)", [user]);
        const parents = await db.pool.query<{ id: string; gender: string }>(
            `INSERT INTO companion_instances (companion_key,base_player_id,gender,hp,dmg,def,spd,crit)
             VALUES ('mossprout',$1,'M',31,31,31,31,31),('mossprout',$1,'F',30,30,30,30,30)
             RETURNING id::text,gender`, [user],
        );
        const male = parents.rows.find(row => row.gender === "M")!.id;
        const female = parents.rows.find(row => row.gender === "F")!.id;
        await expect(base.breedBaseCompanions(user, male, female)).rejects.toThrow("hatchery");
        await base.changeBaseBuilding(user, "build", 1, "hatchery");
        await db.pool.query("UPDATE base_buildings SET ready_at=clock_timestamp()-interval '10 days' WHERE player_id=$1", [user]);
        await expect(base.breedBaseCompanions(user, female, male)).rejects.toThrow("male and one female");

        const roll = vi.spyOn(Math, "random").mockReturnValue(0.5);
        const beforeAttempt = Date.now();
        expect(await base.breedBaseCompanions(user, male, female)).toEqual({ success: false });
        const afterAttempt = Date.now();
        let state = await base.getBase(user);
        expect(state.farm.feed).toBe(4);
        expect(state.breeding.cooldownMinutes).toBe(5);
        for (const id of [male, female]) {
            const ready = Date.parse(state.base.companions.find(row => row.id === id)!.breedReadyAt!);
            expect(ready).toBeGreaterThanOrEqual(beforeAttempt + 5 * 60_000);
            expect(ready).toBeLessThanOrEqual(afterAttempt + 5 * 60_000);
        }
        expect(state.breeding.eggs).toHaveLength(0);
        await expect(base.breedBaseCompanions(user, male, female)).rejects.toThrow("resting");
        const { attemptBreeding } = await import("../src/game/base/baseBreeding.js");
        const client = await db.pool.connect();
        try {
            await client.query("BEGIN");
            const ready = Date.parse(state.base.companions.find(row => row.id === male)!.breedReadyAt!);
            expect(await attemptBreeding(client, user, male, female, ready - 1)).toMatchObject({ error: expect.stringContaining("resting") });
            expect(await attemptBreeding(client, user, male, female, ready)).toEqual({ success: false });
        } finally {
            await client.query("ROLLBACK");
            client.release();
        }
        await db.pool.query("UPDATE companion_instances SET breed_ready_at=NULL WHERE id=ANY($1::bigint[])", [[male, female]]);

        roll.mockReturnValue(0.499999);
        const beforeSuccess = Date.now();
        expect(await base.breedBaseCompanions(user, male, female)).toEqual({ success: true });
        const afterSuccess = Date.now();
        state = await base.getBase(user);
        expect(state.farm.feed).toBe(2);
        for (const id of [male, female]) {
            const ready = Date.parse(state.base.companions.find(row => row.id === id)!.breedReadyAt!);
            expect(ready).toBeGreaterThanOrEqual(beforeSuccess + 5 * 60_000);
            expect(ready).toBeLessThanOrEqual(afterSuccess + 5 * 60_000);
        }
        expect(state.breeding.eggs).toHaveLength(1);
        expect(state.breeding.eggs[0]).toMatchObject({ father: { id: male }, mother: { id: female } });
        expect(state.breeding.eggs[0].name).toContain("Egg");
        expect(state.base.companions.find(row => row.id === female)?.pregnant).toBe(true);
        const { getCompanionTree: eggTree } = await import("../src/game/companions/companionInstances.js");
        expect((await eggTree(male, user))?.eggs).toMatchObject([{ fatherId: male, motherId: female }]);
        expect((await eggTree(male, "someone-else"))).toBeNull();
        await db.pool.query("UPDATE companion_instances SET breed_ready_at=NULL WHERE id=ANY($1::bigint[])", [[male, female]]);
        await expect(base.breedBaseCompanions(user, male, female)).rejects.toThrow("pregnant");
        await expect(base.changeBaseBuilding(user, "demolish", 1, "hatchery")).rejects.toThrow("eggs");

        await db.pool.query("UPDATE base_eggs SET ready_at=clock_timestamp()-interval '1 minute' WHERE player_id=$1", [user]);
        await base.tickBaseBreeding();
        roll.mockRestore();
        state = await base.getBase(user);
        expect(state.breeding.eggs).toHaveLength(0);
        expect(state.base.companions).toHaveLength(3);
        const { getAssetHighlights } = await import("../src/game/players/assetHighlights.js");
        expect((await getAssetHighlights("companion", "mossprout")).recent?.id).toBe(user);
        const child = (await db.pool.query<{ father_id: string; mother_id: string }>(
            "SELECT father_id::text,mother_id::text FROM companion_instances WHERE base_player_id=$1 AND father_id IS NOT NULL", [user],
        )).rows;
        expect(child).toEqual([{ father_id: male, mother_id: female }]);
        expect(state.base.companions.find(row => row.id === female)?.pregnant).toBe(false);
        const { getCompanionTree } = await import("../src/game/companions/companionInstances.js");
        const childId = (await db.pool.query<{ id: string }>("SELECT id::text FROM companion_instances WHERE father_id IS NOT NULL AND base_player_id=$1", [user])).rows[0].id;
        const tree = await getCompanionTree(childId, user);
        expect(tree?.members.map(row => row.id).sort()).toEqual([male, female, childId].sort());
        expect(tree?.members.find(row => row.id === childId)).toMatchObject({ fatherId: male, motherId: female });
        expect((await getCompanionTree(male, user))?.members.map(row => row.id).sort()).toEqual([male, female, childId].sort());
        expect(await getCompanionTree(male, "someone-else")).toBeNull();

        await db.pool.query("UPDATE companion_instances SET breed_ready_at=NULL WHERE id=ANY($1::bigint[])", [[male, female]]);
        const lastRoll = vi.spyOn(Math, "random").mockReturnValue(0.5);
        await expect(base.breedBaseCompanions(user, male, female)).resolves.toEqual({ success: false });
        lastRoll.mockRestore();
        await db.pool.query("UPDATE player_bases SET feed=0 WHERE player_id=$1", [user]);
        await db.pool.query("UPDATE companion_instances SET breed_ready_at=NULL WHERE id=ANY($1::bigint[])", [[male, female]]);
        await expect(base.breedBaseCompanions(user, male, female)).rejects.toThrow("Companion Feed");
    } finally {
        await db.pool.query("DELETE FROM base_eggs WHERE player_id=$1", [user]);
        await db.pool.query("DELETE FROM base_buildings WHERE player_id=$1", [user]);
        await db.pool.query("DELETE FROM companion_instances WHERE player_id=$1 OR base_player_id=$1", [user]);
        await db.pool.query("DELETE FROM player_bases WHERE player_id=$1", [user]);
        await db.pool.query("DELETE FROM players WHERE id=$1", [user]);
        await db.disconnect();
        vi.restoreAllMocks();
    }
}, 30000);
