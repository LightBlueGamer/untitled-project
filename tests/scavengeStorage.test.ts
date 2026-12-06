import { afterEach, describe, expect, test, vi } from "vitest";

const db = vi.hoisted(() => ({ connect: vi.fn(), del: vi.fn() }));
vi.mock("../src/core/database.js", () => ({
    getPool: () => ({ connect: db.connect }),
    getCache: () => ({ del: db.del }),
}));

import { scavengeExperience, scavengeForPlayer } from "../src/game/items/itemStorage.js";
import { defaultPlayerData } from "../src/classes/Player.js";
import { items } from "../src/resources/items.js";

afterEach(() => vi.resetAllMocks());

function mockClient(cooldown: Date | null = null, failSave = false, used = 0, extra: number | boolean = false, voteMultiplier = 1,
    circulation: { item_key: string; quantity: string }[] = []) {
    const query = vi.fn(async (sql: string, values?: unknown[]) => {
        if (sql.includes("SELECT id FROM players")) return { rowCount: 1, rows: [{ id: "1" }] };
        if (sql.includes("SELECT boost_multiplier AS multiplier")) return { rows: [{ multiplier: voteMultiplier }] };
        if (sql.includes("SELECT p.data")) return {
            rows: [{ data: { ...defaultPlayerData, name: "Test", experience: 80 }, companions: [] }],
        };
        if (sql.includes("SELECT equipped_tools, next_scavenge_at")) return {
            rows: [{ equipped_tools: [], next_scavenge_at: cooldown, backpack_key: "small_pouch" }],
        };
        if (sql.includes("AS used")) return { rows: [{ used: String(used) }] };
        if (sql.includes("SELECT bonus_type")) return { rows: extra ? [{ bonus_type: "extraFindChance", multiplier: extra === true ? 0.5 : extra }] : [] };
        if (sql.includes("SUM(quantity)")) return { rows: circulation };
        if (sql.includes("INSERT INTO players")) {
            if (failSave) throw new Error("save failed");
            return { rows: [{ data: JSON.parse(String(values?.[1])) }] };
        }
        return { rows: [], rowCount: 1 };
    });
    const client = { query, release: vi.fn() };
    db.connect.mockResolvedValue(client);
    db.del.mockResolvedValue(1);
    return client;
}

describe("scavenge transaction", () => {
    test("saves XP, inventory and cooldown together before reporting the result", async () => {
        const client = mockClient();
        const result = await scavengeForPlayer("1", () => 0);
        expect(result.status).toBe("found");
        if (result.status !== "found") throw new Error("Expected item");
        expect(result.finds[0].key).toBe("wild_berries");
        expect(result.experienceAwarded).toBeGreaterThan(0);
        expect(result.progression.didLevelUp).toBe(true);
        const sql = client.query.mock.calls.map(call => call[0]);
        expect(sql.some(statement => statement.includes("INSERT INTO player_items"))).toBe(true);
        expect(client.query).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO item_recent_scavenge_scores"), ["wild_berries"]);
        expect(client.query).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO asset_acquisitions"), ["item", "wild_berries", "1"]);
        expect(sql.some(statement => statement.includes("INSERT INTO players"))).toBe(true);
        expect(sql.some(statement => statement.includes("UPDATE player_scavenge_state SET next_scavenge_at"))).toBe(true);
        expect(sql.at(-1)).toBe("COMMIT");
        expect(db.del).toHaveBeenCalledWith("player:1");
    });

    test("applies the active chat XP bonus to scavenging XP", async () => {
        const client = mockClient(null, false, 0, false, 1.5);
        const result = await scavengeForPlayer("1", () => 0);
        expect(result).toMatchObject({
            status: "found",
            experienceAwarded: Math.floor(scavengeExperience(items.wild_berries, 1) * 1.5),
        });

        expect(client.query).toHaveBeenCalledWith(
            expect.stringContaining("SELECT boost_multiplier AS multiplier"), ["1"],
        );
    });

    test("awards XP using the circulation-adjusted value shown in the result", async () => {
        mockClient(null, false, 0, false, 1, [{ item_key: "fieldstone", quantity: "1000000000" }]);
        const result = await scavengeForPlayer("1", () => 0);
        if (result.status !== "found") throw new Error("Expected item");
        const find = result.finds[0];
        expect(find.price).toBeGreaterThan(items.wild_berries.price);
        expect(result.experienceAwarded).toBe(scavengeExperience(find.item, find.quantity, find.price));
        expect(result.experienceAwarded).toBeGreaterThan(scavengeExperience(find.item, find.quantity));
    });

    test("rolls back the inventory and cooldown when saving XP fails", async () => {
        const client = mockClient(null, true);
        await expect(scavengeForPlayer("1", () => 0)).rejects.toThrow("save failed");
        expect(client.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
        expect(client.query).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO item_recent_scavenge_scores"), ["wild_berries"]);
        expect(db.del).not.toHaveBeenCalled();
        expect(client.release).toHaveBeenCalledOnce();
    });

    test("does not grant XP or items on cooldown", async () => {
        const deadline = new Date(Date.now() + 60_000);
        const client = mockClient(deadline);
        const result = await scavengeForPlayer("1", () => 0);
        expect(result).toMatchObject({ status: "cooldown", nextScavengeAt: deadline.toISOString() });
        expect(client.query.mock.calls.some(call => call[0].includes("INSERT INTO player_items"))).toBe(false);
        expect(client.query.mock.calls.some(call => call[0].includes("INSERT INTO players"))).toBe(false);
        expect(client.query.mock.calls.some(call => call[0].includes("INSERT INTO item_recent_scavenge_scores"))).toBe(false);
    });

    test.each([10, 15])("blocks a full or overfull backpack (%i) without spending cooldown", async used => {
        const client = mockClient(null, false, used);
        expect(await scavengeForPlayer("1", () => 0)).toEqual({ status: "full", used, capacity: 10 });
        const statements = client.query.mock.calls.map(call => call[0]);
        expect(statements.some(sql => sql.includes("INSERT INTO player_items"))).toBe(false);
        expect(statements.some(sql => sql.includes("INSERT INTO item_recent_scavenge_scores"))).toBe(false);
        expect(statements.some(sql => sql.includes("INSERT INTO players"))).toBe(false);
        expect(statements.some(sql => sql.includes("SET next_scavenge_at"))).toBe(false);
    });

    test("limits extra finds to available space", async () => {
        const client = mockClient(null, false, 9, 3.5);
        const result = await scavengeForPlayer("1", () => 0);
        expect(result).toMatchObject({ status: "found", finds: [{ quantity: 1 }] });
        expect(client.query.mock.calls.find(call => call[0].includes("INSERT INTO player_items"))?.[1]).toEqual(["1", "wild_berries", 1]);
    });

    test("awards an extra find when there is room", async () => {
        const client = mockClient(null, false, 8, true);
        expect(await scavengeForPlayer("1", () => 0)).toMatchObject({ status: "found", finds: [{ quantity: 2 }] });
        expect(client.query.mock.calls.filter(call => call[0].includes("INSERT INTO item_recent_scavenge_scores"))).toHaveLength(1);
    });

    test.each([
        [0.75, 0.8, 1], [0.9, 0.8, 2], [1, 0.99, 2], [1.25, 0.2, 3], [1.25, 0.3, 2],
        [2, 0.99, 3], [3.8, 0.7, 5], [3.8, 0.9, 4],
    ])("bonus %s with roll %s awards %s finds", async (bonus, roll, expected) => {
        mockClient(null, false, 0, bonus);
        const random = vi.fn().mockReturnValueOnce(roll).mockReturnValue(0);
        const result = await scavengeForPlayer("1", random);
        if (result.status !== "found") throw new Error("Expected find");
        expect(result.finds.reduce((sum, find) => sum + find.quantity, 0)).toBe(expected);
    });

    test("rolls each item independently and awards XP and inventory for every result", async () => {
        const client = mockClient(null, false, 0, 1);
        const random = vi.fn().mockReturnValueOnce(0).mockReturnValueOnce(0.9);
        const result = await scavengeForPlayer("1", random);
        if (result.status !== "found") throw new Error("Expected find");
        expect(result.finds).toHaveLength(2);
        expect(result.finds[0].key).not.toBe(result.finds[1].key);
        expect(result.experienceAwarded).toBe(result.finds.reduce((sum, find) => sum + scavengeExperience(find.item, 1, find.price), 0));
        for (const find of result.finds) {
            expect(client.query).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO player_items"), ["1", find.key, 1]);
            expect(client.query).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO item_recent_scavenge_scores"), [find.key]);
        }
    });
});
