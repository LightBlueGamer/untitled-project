import { afterEach, describe, expect, test, vi } from "vitest";

const db = vi.hoisted(() => ({ connect: vi.fn(), del: vi.fn() }));
vi.mock("../src/core/database.js", () => ({
    getPool: () => ({ connect: db.connect }),
    getCache: () => ({ del: db.del }),
}));

import { robPlayer, robberyAmount } from "../src/game/economy/robStorage.js";

afterEach(() => vi.resetAllMocks());

function mockClient(options: {
    robber?: number; target?: number; missing?: boolean; robberCooldown?: number; targetProtection?: number; failUpdate?: boolean;
} = {}) {
    const query = vi.fn(async (sql: string) => {
        if (sql.includes("FROM players WHERE")) return {
            rows: options.missing ? [{ id: "robber", balance: "1" }] : [
                { id: "robber", balance: String(options.robber ?? 2000) },
                { id: "target", balance: String(options.target ?? 10000) },
            ],
        };
        if (sql.includes("FROM robbery_cooldowns")) return { rows: [
            { id: "robber", robber_ms: options.robberCooldown ?? 0, protected_ms: 0 },
            { id: "target", robber_ms: 0, protected_ms: options.targetProtection ?? 0 },
        ] };
        if (sql.startsWith("UPDATE players") && options.failUpdate) throw new Error("update failed");
        return { rows: [], rowCount: 1 };
    });
    const client = { query, release: vi.fn() };
    db.connect.mockResolvedValue(client);
    db.del.mockResolvedValue(1);
    return client;
}

describe("robbery amounts", () => {
    test.each([
        [2000, 10000, 1000, 58], [2000, 10000, 5000, 290],
        [10000, 2000, 3000, 34], [10000, 10000, 1000, 250], [10000, 10000, 5000, 1250],
        [0, 10000, 1000, 10], [0, 10000, 5000, 50], [0, 1, 1000, 1],
        [0, 0, 1000, 0], [10000, 0, 5000, 0],
        [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, 5000, 1125899906842623],
    ])("calculates robber %i, target %i, share %i as %i", (robber, target, share, amount) => {
        expect(robberyAmount(robber, target, share)).toBe(amount);
    });
    test("rejects invalid balances and shares", () => {
        expect(() => robberyAmount(-1, 100, 1000)).toThrow("Invalid wallet balance");
        expect(() => robberyAmount(1.5, 100, 1000)).toThrow("Invalid wallet balance");
        expect(() => robberyAmount(100, 100, 999)).toThrow("Invalid robbery share");
        expect(() => robberyAmount(100, 100, 5001)).toThrow("Invalid robbery share");
    });
});

describe("robbery transaction", () => {
    test("moves only wallet money and records both cooldowns atomically", async () => {
        const client = mockClient();
        expect(await robPlayer("robber", "target", () => true, () => 3000)).toEqual({ status: "success", amount: 174 });
        const calls = client.query.mock.calls as [string, unknown[]?][];
        expect(calls.find(([sql]) => sql.startsWith("UPDATE players"))?.[1]).toEqual(["robber", ["robber", "target"], 2174, 9826]);
        expect(calls.filter(([sql]) => sql.includes("INSERT INTO robbery_cooldowns"))).toHaveLength(2);
        expect(calls.some(([sql]) => sql.includes("player_bases"))).toBe(false);
        expect(calls.at(-1)?.[0]).toBe("COMMIT");
        expect(db.del).toHaveBeenCalledWith("player:robber");
        expect(db.del).toHaveBeenCalledWith("player:target");
    });

    test("the default random share stays within the requested bounds", async () => {
        mockClient();
        for (let i = 0; i < 10; i++) {
            const result = await robPlayer("robber", "target", () => true);
            expect(result.status).toBe("success");
            if (result.status !== "success") throw new Error("Expected success");
            expect(result.amount).toBeGreaterThanOrEqual(58);
            expect(result.amount).toBeLessThanOrEqual(290);
        }
    });

    test("failure spends the robber cooldown but neither transfers money nor protects the target", async () => {
        const client = mockClient();
        expect(await robPlayer("robber", "target", () => false)).toEqual({ status: "failed" });
        const sql = client.query.mock.calls.map(call => call[0]);
        expect(sql.filter(statement => statement.includes("INSERT INTO robbery_cooldowns"))).toHaveLength(1);
        expect(sql.some(statement => statement.includes("protected_until)\n"))).toBe(false);
        expect(sql.some(statement => statement.startsWith("UPDATE players"))).toBe(false);
        expect(db.del).not.toHaveBeenCalled();
    });

    test("allows an empty-wallet robber and applies the usual cooldowns", async () => {
        const client = mockClient({ robber: 0 });
        expect(await robPlayer("robber", "target", () => true, () => 3000)).toEqual({ status: "success", amount: 30 });
        const calls = client.query.mock.calls as [string, unknown[]?][];
        expect(calls.find(([sql]) => sql.startsWith("UPDATE players"))?.[1]).toEqual(["robber", ["robber", "target"], 30, 9970]);
        expect(calls.filter(([sql]) => sql.includes("INSERT INTO robbery_cooldowns"))).toHaveLength(2);
    });

    test("a failed attempt from an empty wallet still starts the robber cooldown", async () => {
        const client = mockClient({ robber: 0 });
        expect(await robPlayer("robber", "target", () => false)).toEqual({ status: "failed" });
        expect(client.query.mock.calls.filter(([sql]) => sql.includes("INSERT INTO robbery_cooldowns"))).toHaveLength(1);
        expect(client.query.mock.calls.some(([sql]) => sql.startsWith("UPDATE players"))).toBe(false);
    });

    test.each([
        [{ robberCooldown: 5000 }, "robber-cooldown"],
        [{ targetProtection: 5000 }, "target-protected"],
        [{ target: 0 }, "empty-target"],
        [{ missing: true }, "missing-player"],
        [{ robber: Number.MAX_SAFE_INTEGER, target: 10000 }, "wallet-full"],
    ])("does not spend a cooldown for ineligible attempts: %s", async (options, status) => {
        const client = mockClient(options);
        expect(await robPlayer("robber", "target", () => true)).toMatchObject({ status });
        expect(client.query.mock.calls.some(([sql]) => sql.includes("INSERT INTO robbery_cooldowns"))).toBe(false);
    });

    test("rejects self-targeting without connecting", async () => {
        expect(await robPlayer("same", "same")).toEqual({ status: "self" });
        expect(db.connect).not.toHaveBeenCalled();
    });

    test("rolls back cooldown and money on a write failure", async () => {
        const client = mockClient({ failUpdate: true });
        await expect(robPlayer("robber", "target", () => true)).rejects.toThrow("update failed");
        expect(client.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
        expect(client.release).toHaveBeenCalledOnce();
        expect(db.del).not.toHaveBeenCalled();
    });
});
