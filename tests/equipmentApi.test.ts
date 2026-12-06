import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const mocks = vi.hoisted(() => ({
    session: null as { id: string } | null,
    equipCompanion: vi.fn(), unequipCompanion: vi.fn(),
    equipTool: vi.fn(), unequipTool: vi.fn(), state: vi.fn(),
}));
vi.mock("../src/web/auth.js", () => ({ loadSession: async () => mocks.session }));
vi.mock("../src/core/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
vi.mock("../src/game/companions/companionStorage.js", () => ({
    equipCompanion: mocks.equipCompanion, unequipCompanion: mocks.unequipCompanion,
}));
vi.mock("../src/game/items/itemStorage.js", () => ({
    equipPlayerTool: mocks.equipTool, unequipPlayerTool: mocks.unequipTool, getPlayerScavengeState: mocks.state,
}));

import Player from "../src/classes/Player.js";
import router from "../src/api/routes/equipment.js";

let server: Server;
let url: string;
beforeAll(async () => {
    const app = express();
    app.use("/api/equipment", router);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    url = `http://127.0.0.1:${address.port}/api/equipment`;
});
afterAll(async () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
beforeEach(() => {
    vi.resetAllMocks();
    mocks.session = { id: "owner" };
    vi.spyOn(Player, "findById").mockResolvedValue(new Player("Owner", "owner", {
        prestigeCompanionSlot: true, equippedCompanions: ["mossprout", "coinling"],
    }));
});
const post = (body: object, headers = { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" }) =>
    fetch(url, { method: "POST", headers, body: JSON.stringify(body) });

describe("website equipment", () => {
    test("requires a session and same-origin JSON request", async () => {
        mocks.session = null;
        expect((await post({ kind: "tool", action: "equip", key: "iron_pick" })).status).toBe(401);
        mocks.session = { id: "owner" };
        expect((await post({ kind: "tool", action: "equip", key: "iron_pick" }, { "Content-Type": "application/json", "X-Requested-With": "" })).status).toBe(400);
        expect(mocks.equipTool).not.toHaveBeenCalled();
    });

    test("uses the session owner for equips, replacements and unequips", async () => {
        mocks.equipCompanion.mockResolvedValue("equipped");
        mocks.unequipTool.mockResolvedValue("unequipped");
        const equipped = await post({ kind: "companion", action: "equip", key: "sparkit", replace: "coinling", playerId: "other" });
        expect(equipped.status).toBe(200);
        expect(equipped.headers.get("cache-control")).toBe("no-store");
        expect(mocks.equipCompanion).toHaveBeenCalledWith("owner", "sparkit", "coinling");
        expect((await post({ kind: "tool", action: "unequip", key: "iron_pick" })).status).toBe(200);
        expect(mocks.unequipTool).toHaveBeenCalledWith("owner", "iron_pick");
    });

    test("returns every replacement choice and rejects stale or unowned equipment", async () => {
        mocks.equipCompanion.mockResolvedValueOnce("full").mockResolvedValueOnce("stale").mockResolvedValueOnce("unowned");
        const full = await post({ kind: "companion", action: "equip", key: "sparkit" });
        expect(full.status).toBe(409);
        expect(await full.json()).toEqual({ status: "full", equipped: [
            { key: "mossprout", name: "Mossprout" }, { key: "coinling", name: "Coinling" },
        ] });
        for (const status of ["stale", "unowned"]) {
            const result = await post({ kind: "companion", action: "equip", key: "sparkit", replace: "coinling" });
            expect(result.status).toBe(409);
            expect(await result.json()).toMatchObject({ status, error: expect.any(String) });
        }
        mocks.equipTool.mockResolvedValue("full");
        mocks.state.mockResolvedValue({ equippedTools: ["iron_pick", "field_satchel"] });
        const tools = await post({ kind: "tool", action: "equip", key: "moonlit_sieve" });
        expect(await tools.json()).toMatchObject({ status: "full", equipped: [
            { key: "iron_pick", name: "Iron Pick" }, { key: "field_satchel", name: "Field Satchel" },
        ] });
    });

    test("rejects invalid keys and replacement arguments", async () => {
        for (const body of [
            { kind: "tool", action: "equip", key: "missing" },
            { kind: "tool", action: "unequip", key: "iron_pick", replace: "field_satchel" },
            { kind: "companion", action: "equip", key: "sparkit", replace: "" },
        ]) expect((await post(body)).status).toBe(400);
        expect(mocks.equipTool).not.toHaveBeenCalled();
        expect(mocks.equipCompanion).not.toHaveBeenCalled();
    });

    test("passes a selected copy through equips and guards invalid copy IDs", async () => {
        mocks.equipCompanion.mockResolvedValue("equipped");
        mocks.unequipCompanion.mockResolvedValue("unequipped");
        expect((await post({ kind: "companion", action: "equip", key: "sparkit", instanceId: "12" })).status).toBe(200);
        expect(mocks.equipCompanion).toHaveBeenCalledWith("owner", "sparkit", undefined, "12");
        expect((await post({ kind: "companion", action: "unequip", key: "sparkit", instanceId: "12" })).status).toBe(200);
        expect(mocks.unequipCompanion).toHaveBeenCalledWith("owner", "sparkit", "12");
        for (const instanceId of ["0", "-1", "1.5", 12]) {
            expect((await post({ kind: "companion", action: "equip", key: "sparkit", instanceId })).status).toBe(400);
        }
    });
});
