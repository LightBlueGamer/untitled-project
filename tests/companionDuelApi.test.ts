import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const mocks = vi.hoisted(() => ({
    user: null as null | { id: string },
    get: vi.fn(),
    update: vi.fn(),
    status: vi.fn(),
}));
vi.mock("../src/web/auth.js", () => ({ loadSession: async () => mocks.user }));
vi.mock("../src/game/companions/companionDuelStorage.js", () => ({
    getDuel: mocks.get, updateDuel: mocks.update, getDuelStatus: mocks.status,
    acceptDuelChallenge: vi.fn(), cancelDuelChallenge: vi.fn(), createDuelChallenge: vi.fn(),
    joinDuelQueue: vi.fn(), leaveDuelQueue: vi.fn(), searchDuelPlayers: vi.fn(),
}));

import router from "../src/api/routes/duels.js";
import { BattleRequestError } from "../src/game/companions/companionBattleStorage.js";

const id = "c9075a97-286d-4c5f-9f62-80de812de3c0";
let server: Server;
let url: string;
beforeAll(async () => {
    const app = express();
    app.use("/api/duels", router);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    url = `http://127.0.0.1:${address.port}/api/duels`;
});
afterAll(async () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
beforeEach(() => {
    mocks.user = { id: "owner" };
    mocks.get.mockReset().mockResolvedValue({ id });
    mocks.update.mockReset().mockResolvedValue({ id });
    mocks.status.mockReset().mockResolvedValue({ match: null, challenges: [], queued: false, owed: "0" });
});

describe("companion duel API", () => {
    test("requires login and protects mutations", async () => {
        mocks.user = null;
        expect((await fetch(`${url}/status`)).status).toBe(401);
        mocks.user = { id: "owner" };
        expect((await fetch(`${url}/queue/join`, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
        })).status).toBe(400);
        const status = await fetch(`${url}/status`);
        expect(status.headers.get("cache-control")).toBe("no-store");
        expect(mocks.status).toHaveBeenCalledWith("owner");
    });

    test("validates IDs and actions and uses the authenticated participant", async () => {
        const post = (path: string, body: object) => fetch(`${url}/${path}`, {
            method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
            body: JSON.stringify(body),
        });
        expect((await fetch(`${url}/invalid`)).status).toBe(400);
        expect((await post(`${id}/action`, { move: "switch", slot: 1.5, revision: 0 })).status).toBe(400);
        expect((await post(`${id}/action`, { move: "attack", revision: -1 })).status).toBe(400);
        expect((await post("invalid/action", { move: "attack", revision: 0 })).status).toBe(400);
        expect(mocks.update).not.toHaveBeenCalled();
        expect((await post(`${id}/action`, { move: "switch", slot: 1, revision: 0, playerId: "other" })).status).toBe(200);
        expect(mocks.update).toHaveBeenCalledWith("owner", id, 0, { move: "switch", slot: 1 });
        mocks.get.mockRejectedValueOnce(new BattleRequestError("Battle not found.", 404));
        const forbidden = await fetch(`${url}/${id}`);
        expect(forbidden.status).toBe(404);
        expect(await forbidden.json()).toEqual({ error: "Battle not found." });
        expect(mocks.get).toHaveBeenCalledWith("owner", id);
    });
});
