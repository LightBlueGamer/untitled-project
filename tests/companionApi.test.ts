import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const mocks = vi.hoisted(() => ({
    user: null as { id: string } | null,
    player: null as { companions: { key: string; quantity: number }[]; equippedCompanions?: string[] } | null,
    circulation: vi.fn(),
    findById: vi.fn(),
    instances: vi.fn(),
    rename: vi.fn(),
    groups: vi.fn(),
    seen: vi.fn(),
}));
vi.mock("../src/web/auth.js", () => ({ loadSession: async () => mocks.user }));
vi.mock("../src/classes/Player.js", () => ({ default: { findById: mocks.findById } }));
vi.mock("../src/game/companions/companionStorage.js", () => ({
    getCompanionCirculation: mocks.circulation,
}));
vi.mock("../src/game/companions/companionInstances.js", () => ({
    getProfileCompanionInstances: mocks.instances, renameCompanionInstance: mocks.rename,
    getCompanionCollectionGroups: mocks.groups, markCompanionInstancesSeen: mocks.seen,
}));
vi.mock("../src/game/players/assetHighlights.js", () => ({ getAssetHighlights: vi.fn() }));

import router from "../src/api/routes/companions.js";
import { companionSelectionWeights, companions } from "../src/resources/companions.js";
import { rarityWeights } from "../src/resources/rarities.js";
import { getAssetHighlights } from "../src/game/players/assetHighlights.js";

let server: Server;
let url: string;
beforeAll(async () => {
    const app = express();
    app.use("/api/companions", router);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    url = `http://127.0.0.1:${address.port}/api/companions`;
});
afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});
beforeEach(() => {
    mocks.user = null;
    mocks.player = null;
    mocks.findById.mockReset();
    mocks.findById.mockImplementation(async () => mocks.player);
    mocks.circulation.mockReset();
    mocks.instances.mockReset();
    mocks.rename.mockReset();
    mocks.groups.mockReset().mockResolvedValue([]);
    mocks.seen.mockReset().mockResolvedValue([]);
});

describe("companion API", () => {
    test("serves ownership highlights for valid companion variants", async () => {
        const highlights = { recent: null, top: { id: "1", name: "Player", quantity: "3" } };
        vi.mocked(getAssetHighlights).mockResolvedValueOnce(highlights);
        const response = await fetch(`${url}/wiki/mossprout~gold/highlights`);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.json()).toEqual(highlights);
        expect(getAssetHighlights).toHaveBeenCalledWith("companion", "mossprout~gold");
        expect((await fetch(`${url}/wiki/missing/highlights`)).status).toBe(404);
    });
    test("owner notifications and collection include newly hatched base companions without exposing them publicly", async () => {
        mocks.player = { companions: [], equippedCompanions: [] };
        expect((await fetch(`${url}/notifications`)).status).toBe(401);
        mocks.user = { id: "owner" };
        mocks.groups.mockResolvedValue([{ key: "mossprout", quantity: 1, baseQuantity: 1, newCount: 1 }]);
        expect(await (await fetch(`${url}/notifications`)).json()).toEqual({
            groups: [{ key: "mossprout", quantity: 1, baseQuantity: 1, newCount: 1 }],
        });
        const owner = await (await fetch(`${url}/player/owner`)).json();
        expect(owner.companions[0]).toMatchObject({ key: "mossprout", quantity: 1, baseQuantity: 1, newCount: 1 });
        mocks.instances.mockResolvedValue([{ id: "42", key: "mossprout", gender: "F", potential: { HP: 1, DMG: 1, DEF: 1, SPD: 1, CRIT: 1 }, isNew: true, inBase: true }]);
        expect((await (await fetch(`${url}/player/owner/instances`)).json()).companions[0]).toMatchObject({ isNew: true, inBase: true });
        expect(mocks.instances).toHaveBeenLastCalledWith("owner", true);
        mocks.user = { id: "visitor" };
        expect(await (await fetch(`${url}/player/owner`)).json()).toEqual({ companions: [] });
        await fetch(`${url}/player/owner/instances`);
        expect(mocks.instances).toHaveBeenLastCalledWith("owner");
    });

    test("seen markers require the session owner and valid mutation headers and IDs", async () => {
        const post = (ids: unknown, requestedWith = "XMLHttpRequest") => fetch(`${url}/seen`, {
            method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": requestedWith },
            body: JSON.stringify({ ids, playerId: "other" }),
        });
        expect((await post(["42"])).status).toBe(401);
        mocks.user = { id: "owner" };
        expect((await post(["42"], "")).status).toBe(400);
        for (const ids of [[], [42], ["0"], ["-1"], ["9223372036854775808"], Array(501).fill("1")]) {
            expect((await post(ids)).status).toBe(400);
        }
        expect(mocks.seen).not.toHaveBeenCalled();
        mocks.seen.mockResolvedValue(["42"]);
        const result = await post(["42", "43"]);
        expect(result.headers.get("cache-control")).toBe("no-store");
        expect(await result.json()).toEqual({ seenIds: ["42"] });
        expect(mocks.seen).toHaveBeenCalledWith("owner", ["42", "43"]);
    });

    test("individual inventory exposes traits and status without merging duplicates", async () => {
        mocks.player = { companions: [], equippedCompanions: [] };
        const potential = { HP: 1, DMG: 2, DEF: 3, SPD: 4, CRIT: 5 };
        mocks.instances.mockResolvedValue([
            { id: "1", key: "mossprout", gender: "M", potential, equipped: true, teamSlot: null },
            { id: "2", key: "mossprout", gender: "F", nickname: "Sprout", potential: { ...potential, HP: 31 }, equipped: false, teamSlot: 1 },
        ]);
        const result = await fetch(`${url}/player/other/instances`);
        expect(result.headers.get("cache-control")).toBe("no-store");
        expect((await result.json()).companions).toEqual([
            expect.objectContaining({ id: "1", name: "Mossprout", speciesName: "Mossprout", gender: "M", potential, stats: { HP: 45, DMG: 12, DEF: 18, SPD: 16, CRIT: 3 }, equipped: true, teamSlot: null }),
            expect.objectContaining({ id: "2", name: "Sprout", speciesName: "Mossprout", gender: "F", stats: { HP: 59, DMG: 12, DEF: 18, SPD: 16, CRIT: 3 }, equipped: false, teamSlot: 1 }),
        ]);
        expect(mocks.instances).toHaveBeenCalledWith("other");
        mocks.player = null;
        expect((await fetch(`${url}/player/missing/instances`)).status).toBe(404);
    });

    test("rename requires authentication and JSON mutation headers and validates names and IDs", async () => {
        const post = (name: unknown, id = "123", requestedWith = "XMLHttpRequest") => fetch(`${url}/instances/${id}/name`, {
            method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": requestedWith }, body: JSON.stringify({ name }),
        });
        expect((await post("Sprout")).status).toBe(401);
        mocks.user = { id: "owner" };
        expect((await post("Sprout", "123", "")).status).toBe(400);
        for (const name of [null, 42, "x".repeat(33), "Bad\nName", "Bad\u200bName"]) {
            const result = await post(name);
            expect(result.status).toBe(400);
            expect(await result.json()).toHaveProperty("error");
        }
        expect((await post("Sprout", "not-an-id")).status).toBe(400);
        expect(mocks.rename).not.toHaveBeenCalled();
    });

    test("rename uses the session owner, trims names, supports resetting and reports unowned copies", async () => {
        mocks.user = { id: "owner" };
        mocks.rename.mockResolvedValue(true);
        const post = (name: string) => fetch(`${url}/instances/123/name`, {
            method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
            body: JSON.stringify({ name, playerId: "other" }),
        });
        const renamed = await post("  Sprout  ");
        expect(renamed.headers.get("cache-control")).toBe("no-store");
        expect(await renamed.json()).toEqual({ nickname: "Sprout" });
        expect(mocks.rename).toHaveBeenLastCalledWith("owner", "123", "Sprout");
        expect(await (await post("   ")).json()).toEqual({ nickname: null });
        expect(mocks.rename).toHaveBeenLastCalledWith("owner", "123", null);
        mocks.rename.mockResolvedValue(false);
        const unowned = await post("Sprout");
        expect(unowned.status).toBe(404);
        expect(await unowned.json()).toHaveProperty("error");
    });

    test("shows circulation for all species and historical keys as exact strings", async () => {
        mocks.circulation.mockResolvedValue([
            { key: "mossprout", quantity: "9007199254740993" }, { key: "retired", quantity: "2" },
        ]);
        const response = await fetch(`${url}/circulation`);
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        const data = await response.json();
        expect(data.companions).toHaveLength(Object.keys(companions).length + 1);
        expect(data.companions).toContainEqual(expect.objectContaining({ key: "mossprout", quantity: "9007199254740993" }));
        expect(data.companions).toContainEqual(expect.objectContaining({ key: "coinling", quantity: "0" }));
        expect(data.companions).toContainEqual({ key: "retired", name: null, rarity: null, quantity: "2", odds: null });
        const weights = companionSelectionWeights(await mocks.circulation());
        const total = weights.reduce((sum, entry) => sum + entry.weight, 0);
        for (const key of ["mossprout", "coinling", "auroragon"]) {
            const odds = data.companions.find((entry: { key: string }) => entry.key === key).odds;
            expect(odds).toBeCloseTo(total / weights.find(entry => entry.key === key)!.weight);
            const wiki = await (await fetch(`${url}/wiki/${key}`)).json();
            expect(odds).toBeCloseTo(100 / wiki.percentage);
        }
    });

    test("mine requires login and exposes the logged-in player's inventory", async () => {
        expect((await fetch(`${url}/mine`)).status).toBe(401);
        mocks.user = { id: "player-a" };
        expect((await fetch(`${url}/mine`)).status).toBe(404);
        mocks.player = { companions: [{ key: "mossprout", quantity: 2 }] };
        const response = await fetch(`${url}/mine`);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ companions: [{ key: "mossprout", quantity: 2 }] });
        expect(mocks.findById).toHaveBeenCalledWith("player-a");
    });

    test("public profile inventories identify names, quantities, equipment and retired companions", async () => {
        mocks.player = {
            companions: [{ key: "mossprout", quantity: 3 }, { key: "retired", quantity: 1 }],
            equippedCompanions: ["mossprout"],
        };
        const response = await fetch(`${url}/player/other`);
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        const inventory = await response.json();
        expect(inventory).toEqual({ companions: [
            expect.objectContaining({ key: "mossprout", name: "Mossprout", rarity: "Common", quantity: 3, equipped: true, effect: companions.mossprout.description, stats: companions.mossprout.stats }),
            { key: "retired", name: null, rarity: null, quantity: 1, equipped: false, effect: null, stats: null },
        ] });
        expect(inventory.companions[0]).not.toHaveProperty("newCount");
        expect(inventory.companions[0]).not.toHaveProperty("baseQuantity");
        expect(mocks.findById).toHaveBeenCalledWith("other");
        mocks.player = { companions: [], equippedCompanions: [] };
        expect(await (await fetch(`${url}/player/empty`)).json()).toEqual({ companions: [] });
        mocks.player = null;
        expect((await fetch(`${url}/player/missing`)).status).toBe(404);
    });
    test("wiki reports live circulation-adjusted odds without exposing base weight", async () => {
        const counts = [{ key: "mossprout", quantity: "100" }, { key: "coinling", quantity: "50" }];
        mocks.circulation.mockResolvedValue(counts);
        const response = await fetch(`${url}/wiki/mossprout`);
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        const data = await response.json();
        const weights = companionSelectionWeights(counts);
        const expected = weights.find(item => item.key === "mossprout")!.weight;
        expect(data).toMatchObject({
            name: "Mossprout", rarity: "Common", quantity: "100",
            weight: expected, stats: companions.mossprout.stats, description: companions.mossprout.description,
            lore: companions.mossprout.lore, abilityDescription: companions.mossprout.abilityDescription,
        });
        expect(data.percentage).toBeCloseTo(expected / weights.reduce((sum, item) => sum + item.weight, 0) * 100, 12);
        expect(data).not.toHaveProperty("chanceWeight");
        expect(data).not.toHaveProperty("rawDetails");
        const detailed = await (await fetch(`${url}/wiki/mossprout?details=1`)).json();
        expect(detailed.rawDetails).toMatchObject({
            key: "mossprout", baseWeight: companions.mossprout.chanceWeight,
            rarityWeight: rarityWeights[companions.mossprout.rarity],
            circulationDivisor: 5, adjustedWeight: expected,
            totalWeight: weights.reduce((sum, item) => sum + item.weight, 0),
            bonus: companions.mossprout.bonus,
        });
        const commonTotal = Object.values(companions)
            .filter(item => item.rarity === companions.mossprout.rarity)
            .reduce((sum, item) => sum + item.chanceWeight, 0);
        expect(detailed.rawDetails.rarityIndividualTotal).toBeCloseTo(
            commonTotal - companions.mossprout.chanceWeight - companions.coinling.chanceWeight
            + companions.mossprout.chanceWeight / 5 + companions.coinling.chanceWeight / 3);
        expect(detailed.rawDetails.probabilityPercent).toBe(data.percentage);
        expect((await fetch(`${url}/wiki/retired`)).status).toBe(404);
    });

    test("profile and wiki distinguish a variant while using species circulation and odds", async () => {
        mocks.player = { companions: [{ key: "mossprout~gold", quantity: 1 }], equippedCompanions: ["mossprout~gold"] };
        mocks.circulation.mockResolvedValue([{ key: "mossprout", quantity: "100" }]);
        const inventory = await (await fetch(`${url}/player/other`)).json();
        expect(inventory.companions[0]).toMatchObject({ name: "Gold Mossprout", equipped: true, effect: expect.stringContaining("6.25% more XP"), stats: { HP: 56 } });
        const base = await (await fetch(`${url}/wiki/mossprout`)).json();
        const variant = await (await fetch(`${url}/wiki/mossprout~gold?details=1`)).json();
        expect(variant).toMatchObject({ name: "Gold Mossprout", quantity: "100", stats: { HP: 56 }, variant: { denominator: 5000 } });
        expect(variant.weight).toBe(base.weight);
        expect(variant.percentage).toBeCloseTo(base.percentage / 5000, 15);
        expect(variant.rawDetails.bonus.multiplier).toBeCloseTo(1.0625);
    });
});
