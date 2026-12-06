import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    row: null as null | { playerId: string; id: string; revision: number; state: unknown },
    team: ["mossprout", "coinling"],
    opponent: { id: "other", name: "Other Player" } as null | { id: string; name: string },
    statements: [] as string[],
}));

vi.mock("../src/game/companions/teamStorage.js", () => ({ getIndividualCompanionTeam: async () => [...mocks.team] }));
vi.mock("../src/core/database.js", () => {
    const query = async (sql: string, params: unknown[] = []) => {
        mocks.statements.push(sql);
        if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
        if (sql.startsWith("SELECT id FROM players")) return { rows: [{ id: params[0] }], rowCount: 1 };
        if (sql.startsWith("SELECT 1 FROM companion_duels")) return { rows: [], rowCount: 0 };
        if (sql.startsWith("SELECT id, btrim")) return { rows: mocks.opponent ? [mocks.opponent] : [], rowCount: mocks.opponent ? 1 : 0 };
        if (sql.startsWith("SELECT id, revision, state FROM companion_battles")) {
            const row = mocks.row?.playerId === params[0] ? structuredClone(mocks.row) : null;
            return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
        }
        if (sql.includes("INSERT INTO companion_battles")) {
            mocks.row = { playerId: String(params[0]), id: String(params[1]), revision: 0, state: JSON.parse(String(params[2])) };
            return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith("UPDATE companion_battles")) {
            if (!mocks.row || mocks.row.playerId !== params[0]) throw new Error("Missing mock battle");
            mocks.row.state = JSON.parse(String(params[1]));
            mocks.row.revision = Number(params[2]);
            return { rows: [], rowCount: 1 };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
    };
    return { getPool: () => ({ query, connect: async () => ({ query, release() {} }) }) };
});

import { getBattle, startBattle, updateBattle } from "../src/game/companions/companionBattleStorage.js";

beforeEach(() => {
    mocks.row = null;
    mocks.team = ["mossprout", "coinling"];
    mocks.opponent = { id: "other", name: "Other Player" };
    mocks.statements = [];
});

describe("companion battle storage", () => {
    test("snapshots and resumes battles without exposing the bot's planned move", async () => {
        const started = await startBattle("owner");
        expect(started.battle.player.team).toHaveLength(2);
        expect(started.battle).not.toHaveProperty("botAction");
        expect(started.battle.opponent).toEqual({ id: "other", name: "Other Player" });
        expect(started.battle.bot.team[1]).toBeNull();
        expect(mocks.statements.some(sql => sql.includes("id <> $1") && sql.includes("ORDER BY random()"))).toBe(true);
        expect(mocks.row?.state).toHaveProperty("botAction");
        mocks.team = ["sparkit"];
        const resumed = await getBattle("owner");
        expect(resumed?.battle.player.team.map(member => member.key)).toEqual(["mossprout", "coinling"]);
        expect(resumed?.battle.opponent).toEqual({ id: "other", name: "Other Player" });
        expect(await getBattle("other")).toBeNull();
        await expect(startBattle("owner")).rejects.toMatchObject({ status: 409 });
        expect(mocks.statements.some(sql => sql.includes("players WHERE id") && sql.includes("FOR UPDATE"))).toBe(true);
    });

    test("serializes revisions, rejects stale moves, and permits a new battle after forfeit", async () => {
        const started = await startBattle("owner");
        const updated = await updateBattle("owner", started.id, 0, { move: "rest" });
        expect(updated.revision).toBe(1);
        expect(updated.battle.round).toBe(2);
        expect(updated.battle.events?.some(event => event.side === "player" && event.kind === "rest")).toBe(true);
        await expect(updateBattle("owner", started.id, 0, { move: "attack" })).rejects.toMatchObject({ status: 409 });
        await expect(updateBattle("other", started.id, 1, { move: "attack" })).rejects.toMatchObject({ status: 404 });
        expect((await getBattle("owner"))?.revision).toBe(1);
        expect((await getBattle("owner"))?.battle.events).toEqual(updated.battle.events);
        const forfeited = await updateBattle("owner", started.id, 1, "forfeit");
        expect(forfeited.battle.result).toBe("forfeit");
        expect(forfeited.battle.events).toEqual([]);
        expect(await getBattle("owner")).toBeNull();
        await expect(updateBattle("owner", started.id, 2, { move: "rest" })).rejects.toMatchObject({ status: 409 });
        const next = await startBattle("owner");
        expect(next.id).not.toBe(started.id);
        expect(next.revision).toBe(0);
        expect(mocks.statements.some(sql => sql.includes("companion_battles WHERE player_id") && sql.includes("FOR UPDATE"))).toBe(true);
    });

    test("uses a clearly identified challenger when no other player is available", async () => {
        mocks.opponent = null;
        const started = await startBattle("owner");
        expect(started.battle.opponent).toEqual({ id: null, name: "Arena Challenger" });
    });
});
