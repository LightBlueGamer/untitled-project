import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

const databaseUrl = process.env.ROB_TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)("robbery on PostgreSQL", () => {
    let db: typeof import("../src/core/database.js");
    let rob: typeof import("../src/game/economy/robStorage.js");
    const ids = Array.from({ length: 8 }, () => `rob-${randomUUID()}`);
    const [first, second, victim, failed, next, otherVictim, broke, lastVictim] = ids;

    beforeAll(async () => {
        process.env.POSTGRES_URL = databaseUrl;
        process.env.REDIS_URL = process.env.ROB_TEST_REDIS_URL ?? "redis://127.0.0.1:19865";
        db = await import("../src/core/database.js");
        rob = await import("../src/game/economy/robStorage.js");
        const { default: Player } = await import("../src/classes/Player.js");
        vi.spyOn(Player, "invalidate").mockResolvedValue();
        await db.initDatabase();
        for (const [index, id] of ids.entries()) {
            const balance = index === 6 ? 0 : index === 7 ? 1 : index === 2 || index === 5 ? 10000 : 2000;
            await db.pool.query("INSERT INTO players (id,data) VALUES ($1,$2::jsonb)", [id, JSON.stringify({ balance })]);
        }
        await db.pool.query("INSERT INTO player_bases (player_id,money) VALUES ($1,50000),($2,50000)", [victim, lastVictim]);
    });

    afterAll(async () => {
        if (db) {
            await db.pool.query("DELETE FROM robbery_cooldowns WHERE player_id=ANY($1::text[])", [ids]);
            await db.pool.query("DELETE FROM player_bases WHERE player_id=ANY($1::text[])", [ids]);
            await db.pool.query("DELETE FROM players WHERE id=ANY($1::text[])", [ids]);
            await db.disconnect();
        }
        vi.restoreAllMocks();
    });

    test("concurrent attackers cannot bypass target protection or touch the vault", async () => {
        const results = await Promise.all([
            rob.robPlayer(first, victim, () => true, () => 3000),
            rob.robPlayer(second, victim, () => true, () => 3000),
        ]);
        expect(results.filter(result => result.status === "success")).toEqual([{ status: "success", amount: 174 }]);
        expect(results.filter(result => result.status === "target-protected")).toHaveLength(1);
        const wallets = await db.pool.query<{ id: string; balance: number }>(
            "SELECT id, (data->>'balance')::int AS balance FROM players WHERE id=ANY($1::text[])", [[first, second, victim]],
        );
        expect(wallets.rows.find(row => row.id === victim)?.balance).toBe(9826);
        expect(wallets.rows.filter(row => row.id !== victim).map(row => row.balance).sort()).toEqual([2000, 2174]);
        expect((await db.pool.query("SELECT money FROM player_bases WHERE player_id=$1", [victim])).rows[0].money).toBe(50000);
        await db.initDatabase();
        const winner = wallets.rows.find(row => row.id !== victim && row.balance === 2174)!.id;
        expect(await rob.robPlayer(winner, victim, () => true)).toMatchObject({ status: "robber-cooldown" });
    });

    test("failed attempts use the robber cooldown without protecting the target", async () => {
        expect(await rob.robPlayer(failed, otherVictim, () => false)).toEqual({ status: "failed" });
        expect(await rob.robPlayer(failed, otherVictim, () => true)).toMatchObject({ status: "robber-cooldown" });
        expect(await rob.robPlayer(next, otherVictim, () => true, () => 3000)).toEqual({ status: "success", amount: 174 });
    });

    test("an empty-wallet robber can take the target's last dollar without touching its vault", async () => {
        expect(await rob.robPlayer(broke, lastVictim, () => true)).toEqual({ status: "success", amount: 1 });
        const wallets = await db.pool.query<{ id: string; balance: number }>(
            "SELECT id, (data->>'balance')::int AS balance FROM players WHERE id=ANY($1::text[])", [[broke, lastVictim]],
        );
        expect(wallets.rows.find(row => row.id === broke)?.balance).toBe(1);
        expect(wallets.rows.find(row => row.id === lastVictim)?.balance).toBe(0);
        expect((await db.pool.query("SELECT money FROM player_bases WHERE player_id=$1", [lastVictim])).rows[0].money).toBe(50000);
        expect(await rob.robPlayer(broke, lastVictim, () => true)).toMatchObject({ status: "robber-cooldown" });
    });
});
