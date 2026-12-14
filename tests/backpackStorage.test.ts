import { afterEach, describe, expect, test, vi } from "vitest";

const db = vi.hoisted(() => ({ connect: vi.fn(), query: vi.fn(), del: vi.fn() }));
vi.mock("../src/core/database.js", () => ({
    getPool: () => ({ connect: db.connect, query: db.query }),
    getCache: () => ({ del: db.del }),
}));

import { craftPlayerItem, getPlayerItemProfile, getPlayerScavengeState, initializeItemStorage, sellPlayerItem, sellPlayerItems } from "../src/game/items/itemStorage.js";
import { defaultPlayerData } from "../src/classes/Player.js";
import { items } from "../src/resources/items.js";

afterEach(() => vi.resetAllMocks());

function mockClient(options: {
    backpack?: string; inventory?: Record<string, number>; equipped?: boolean; failSave?: boolean;
    circulation?: { item_key: string; quantity: string }[];
} = {}) {
    const query = vi.fn(async (sql: string, values?: unknown[]) => {
        if (sql.includes("SELECT id FROM players")) return { rowCount: 1, rows: [{ id: "1" }] };
        if (sql.includes("SELECT pinned_recipes")) return { rows: [{ pinned_recipes: [], protect_items: false }] };
        if (sql.includes("SELECT protected_items")) return { rows: [{ protected_items: [], protected_categories: [], protected_rarities: [] }] };
        if (sql.includes("SELECT item_key, SUM(quantity)")) return { rows: options.circulation ?? [] };
        if (sql.includes("SELECT equipped_tools FROM player_scavenge_state")) {
            return { rows: [{ equipped_tools: options.equipped ? ["iron_pick"] : [] }] };
        }
        if (sql.includes("SELECT p.data")) return {
            rows: [{ data: { ...defaultPlayerData, name: "Test", balance: 100 }, companions: [] }],
        };
        if (sql.includes("SELECT backpack_key")) return { rows: [{ backpack_key: options.backpack ?? "small_pouch" }] };
        if (sql.includes("SELECT quantity FROM player_items")) {
            const quantity = options.inventory?.[String(values?.[1])] ?? 0;
            return { rows: quantity ? [{ quantity }] : [] };
        }
        if (sql.includes("INSERT INTO players")) {
            if (options.failSave) throw new Error("save failed");
            return { rows: [{ data: JSON.parse(String(values?.[1])) }] };
        }
        if (sql.includes("array_remove")) return { rowCount: options.equipped ? 1 : 0, rows: [] };
        return { rowCount: 1, rows: [] };
    });
    const client = { query, release: vi.fn() };
    db.connect.mockResolvedValue(client);
    db.del.mockResolvedValue(1);
    return client;
}

describe("backpack crafting", () => {
    test("profile inventory reports equipped and unequipped tool effects, consumables, and items without effects", async () => {
        db.query.mockImplementation(async (sql: string) => {
            if (sql.includes("FROM player_items")) return { rows: ["iron_pick", "moonlit_sieve", "wild_berries", "trail_rations", "flat_xp_tome_common", "fieldstone", "shoulder_bag", "retired"]
                .map(item_key => ({ item_key, quantity: 1 })) };
            if (sql.includes("FROM player_item_bonuses")) return { rows: [] };
            throw new Error(`Unexpected query: ${sql}`);
        });
        const client = {
            query: vi.fn(async (sql: string) => {
                if (sql.includes("SELECT data FROM players")) return { rows: [{ data: defaultPlayerData }] };
                if (sql.includes("SELECT equipped_tools")) return {
                    rows: [{ equipped_tools: ["iron_pick"], next_scavenge_at: null, backpack_key: "small_pouch" }],
                };
                return { rows: [] };
            }),
            release: vi.fn(),
        };
        db.connect.mockResolvedValue(client);
        const profile = await getPlayerItemProfile("1", 1);
        const effect = (key: string) => profile.items.find(item => item.key === key)?.effect;
        expect(effect("iron_pick")).toBe("When equipped: 1.8× chance weight for Material items.");
        expect(effect("moonlit_sieve")).toBe("When equipped: 1.6× chance weight for Rare and higher items.");
        expect(effect("wild_berries")).toBe("When used: Increases Rare-or-better item weights by 1.05× for 20 minutes.");
        expect(effect("trail_rations")).toBe("When used: Adds a 5% chance to find an extra item for 25 minutes.");
        expect(effect("flat_xp_tome_common")).toBe("When used: Grants 25 base XP. Normal XP bonuses apply.");
        expect(effect("shoulder_bag")).toBe("When equipped: 20 inventory slots.");
        expect(effect("fieldstone")).toBeNull();
        expect(effect("retired")).toBeNull();
        expect(profile.items.find(item => item.key === "wild_berries")?.usable).toBe(true);
        expect(profile.items.find(item => item.key === "flat_xp_tome_common")?.usable).toBe(true);
        expect(profile.items.find(item => item.key === "fieldstone")?.usable).toBe(false);
    });

    test("defaults missing state to the starter pouch and migrates existing tables", async () => {
        db.query.mockResolvedValue({ rows: [] });
        expect(await getPlayerScavengeState("1")).toMatchObject({ backpackKey: "small_pouch" });
        const client = mockClient();
        await initializeItemStorage();
        const schema = client.query.mock.calls.find(call => call[0].includes("ALTER TABLE player_scavenge_state"))?.[0];
        expect(schema).toContain("ADD COLUMN IF NOT EXISTS backpack_key TEXT NOT NULL DEFAULT 'small_pouch'");
        expect(client.query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
    });

    test("replaces the equipped previous tier and consumes ingredients atomically", async () => {
        const client = mockClient({ inventory: { scrap_cloth: 3, leather_strip: 3, copper_wire: 2 } });
        expect(await craftPlayerItem("1", "shoulder_bag")).toEqual({ status: "crafted", item: items.shoulder_bag });
        expect(client.query).toHaveBeenCalledWith(
            "UPDATE player_scavenge_state SET backpack_key = $2 WHERE player_id = $1", ["1", "shoulder_bag"],
        );
        expect(client.query).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO asset_acquisitions"), ["item", "shoulder_bag", "1"]);
        expect(client.query.mock.calls.some(call => call[0].includes("INSERT INTO player_items"))).toBe(false);
        expect(client.query.mock.calls.filter(call => call[0].includes("DELETE FROM player_items"))).toHaveLength(2);
        expect(client.query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
    });

    test("rejects skipped tiers and missing ingredients without consuming anything", async () => {
        const first = mockClient();
        expect(await craftPlayerItem("1", "travel_pack")).toMatchObject({ status: "missing", item: items.shoulder_bag });
        expect(first.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
        const second = mockClient({ inventory: { scrap_cloth: 3 } });
        expect(await craftPlayerItem("1", "shoulder_bag")).toMatchObject({ status: "missing", item: items.leather_strip });
        expect(second.query.mock.calls.some(call => call[0].includes("DELETE FROM player_items"))).toBe(false);
        expect(second.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
    });
});

describe("selling items", () => {
    test("bulk sale validates all inventory before changing anything", async () => {
        const client = mockClient({ inventory: { wild_berries: 2, fieldstone: 1 } });
        const selection = [{ item: "wild_berries", quantity: 1 }, { item: "fieldstone", quantity: 3 }];
        expect(await sellPlayerItems("1", selection)).toEqual({ status: "unowned", key: "fieldstone", owned: 1 });
        expect(client.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
        expect(client.query.mock.calls.some(call => call[0].includes("DELETE FROM player_items"))).toBe(false);
        expect(client.query.mock.calls.some(call => call[0].includes("INSERT INTO bot_shop_resale_stock"))).toBe(false);
        expect(await sellPlayerItems("1", [{ item: "fieldstone", quantity: 1 }, { item: "fieldstone", quantity: 1 }])).toEqual({ status: "invalid" });
    });

    test("bulk sale always rejects tools", async () => {
        expect(await sellPlayerItems("1", [{ item: "iron_pick", quantity: 1 }]))
            .toEqual({ status: "protected", key: "iron_pick" });
        expect(db.connect).not.toHaveBeenCalled();
    });

    test("bulk sale credits the combined proceeds for non-tool items", async () => {
        const client = mockClient({ inventory: { wild_berries: 3, fieldstone: 2 } });
        const result = await sellPlayerItems("1", [{ item: "wild_berries", quantity: 2 }, { item: "fieldstone", quantity: 1 }]);
        expect(result).toMatchObject({ status: "sold", proceeds: 8 + items.fieldstone.price, items: [
            { item: items.wild_berries, amount: 2, unequipped: false }, { item: items.fieldstone, amount: 1, unequipped: false },
        ] });
        const save = client.query.mock.calls.find(call => call[0].includes("INSERT INTO players"));
        expect(JSON.parse(String(save?.[1]?.[1])).balance).toBe(100 + 8 + items.fieldstone.price);
        expect(client.query.mock.calls.filter(call => call[0].includes("INSERT INTO bot_shop_resale_stock"))
            .map(call => call[1])).toEqual([["fieldstone", 1], ["wild_berries", 2]]);
        expect(client.query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
    });

    test("requires confirmation before selling a tool", async () => {
        expect(await sellPlayerItem("1", "iron_pick", 1)).toEqual({ status: "confirmation-required" });
        expect(db.connect).not.toHaveBeenCalled();
    });

    test("sells a confirmed unequipped tool", async () => {
        const client = mockClient({ inventory: { iron_pick: 1 } });
        const result = await sellPlayerItem("1", "iron_pick", 1, undefined, true);
        expect(result).toMatchObject({ status: "sold", proceeds: items.iron_pick.price, unequipped: false });
        const save = client.query.mock.calls.find(call => call[0].includes("INSERT INTO players"));
        expect(JSON.parse(String(save?.[1]?.[1])).balance).toBe(100 + items.iron_pick.price);
        expect(client.query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
        expect(db.del).toHaveBeenCalledWith("player:1");
    });

    test("never sells an equipped tool, even after confirmation", async () => {
        const client = mockClient({ inventory: { iron_pick: 1 }, equipped: true });
        expect(await sellPlayerItem("1", "iron_pick", 1, undefined, true)).toEqual({ status: "equipped" });
        expect(client.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
        expect(client.query.mock.calls.some(call => call[0].includes("DELETE FROM player_items"))).toBe(false);
    });

    test("rejects a stale sale quote without changing inventory or balance", async () => {
        const client = mockClient({ inventory: { wild_berries: 2 }, circulation: [
            { item_key: "wild_berries", quantity: "2" }, { item_key: "fieldstone", quantity: "1000000000" },
        ] });
        expect(await sellPlayerItem("1", "wild_berries", 1, 4)).toEqual({ status: "price-changed" });
        expect(client.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
        expect(client.query.mock.calls.some(call => call[0].includes("INSERT INTO bot_shop_resale_stock"))).toBe(false);
    });

    test("cannot partially sell an equipped tool, even after confirmation", async () => {
        const client = mockClient({ inventory: { iron_pick: 2 }, equipped: true });
        expect(await sellPlayerItem("1", "iron_pick", 1, undefined, true)).toEqual({ status: "equipped" });
        expect(client.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
        expect(client.query.mock.calls.some(call => call[0].includes("DELETE FROM player_items"))).toBe(false);
        expect(client.query.mock.calls.some(call => call[0].includes("array_remove"))).toBe(false);
    });

    test("rejects invalid quantities, unsellable items, and insufficient stock", async () => {
        expect(await sellPlayerItem("1", "wild_berries", 0)).toEqual({ status: "invalid" });
        expect(await sellPlayerItem("1", "wild_berries", 1.5)).toEqual({ status: "invalid" });
        expect(await sellPlayerItem("1", "small_pouch", 1)).toEqual({ status: "invalid" });
        const client = mockClient({ inventory: { wild_berries: 2 } });
        expect(await sellPlayerItem("1", "wild_berries", 3)).toEqual({ status: "unowned", owned: 2 });
        expect(client.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
    });

    test("rolls inventory back when saving the balance fails", async () => {
        const client = mockClient({ inventory: { wild_berries: 1 }, failSave: true });
        await expect(sellPlayerItem("1", "wild_berries", 1)).rejects.toThrow("save failed");
        expect(client.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
        expect(db.del).not.toHaveBeenCalled();
    });

    test("a cache error after commit does not turn a completed sale into a failure", async () => {
        const client = mockClient({ inventory: { wild_berries: 1 } });
        db.del.mockRejectedValue(new Error("cache unavailable"));
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            expect(await sellPlayerItem("1", "wild_berries", 1)).toMatchObject({ status: "sold", proceeds: 4 });
            expect(client.query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
            expect(log).toHaveBeenCalled();
        } finally {
            log.mockRestore();
        }
    });
});
