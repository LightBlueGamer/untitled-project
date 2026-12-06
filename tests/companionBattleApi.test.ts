import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const mocks = vi.hoisted(() => ({
    user: null as null | { id: string },
    get: vi.fn(),
    start: vi.fn(),
    update: vi.fn(),
}));
vi.mock("../src/web/auth.js", () => ({ loadSession: async () => mocks.user }));
vi.mock("../src/game/companions/companionBattleStorage.js", () => ({
    getBattle: mocks.get,
    startBattle: mocks.start,
    updateBattle: mocks.update,
    BattleRequestError: class BattleRequestError extends Error {
        constructor(message: string, public status: number) { super(message); }
    },
}));

import router from "../src/api/routes/battles.js";
import { BattleRequestError } from "../src/game/companions/companionBattleStorage.js";

let server: Server;
let url: string;
beforeAll(async () => {
    const app = express();
    app.use("/api/battles", router);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    url = `http://127.0.0.1:${address.port}/api/battles`;
});
afterAll(async () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
beforeEach(() => {
    mocks.user = { id: "owner" };
    mocks.get.mockReset().mockResolvedValue(null);
    mocks.start.mockReset().mockResolvedValue({ id: "match" });
    mocks.update.mockReset().mockResolvedValue({ id: "match", revision: 1 });
});

describe("companion battle API", () => {
    test("requires login and protects mutations, using the authenticated player", async () => {
        mocks.user = null;
        expect((await fetch(url)).status).toBe(401);
        mocks.user = { id: "owner" };
        expect((await fetch(`${url}/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status).toBe(400);
        const response = await fetch(`${url}/start`, {
            method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
            body: JSON.stringify({ playerId: "other" }),
        });
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(mocks.start).toHaveBeenCalledWith("owner");
    });

    test("validates actions and surfaces stale revisions", async () => {
        const post = (body: object) => fetch(`${url}/match/action`, {
            method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
            body: JSON.stringify(body),
        });
        expect((await post({ move: "switch", slot: 1.5, revision: 0 })).status).toBe(400);
        expect((await post({ move: "attack", revision: -1 })).status).toBe(400);
        expect(mocks.update).not.toHaveBeenCalled();
        expect((await post({ move: "switch", slot: 1, revision: 0, playerId: "other" })).status).toBe(200);
        expect(mocks.update).toHaveBeenCalledWith("owner", "match", 0, { move: "switch", slot: 1 });
        mocks.update.mockRejectedValueOnce(new BattleRequestError("Battle changed.", 409));
        const stale = await post({ move: "attack", revision: 0 });
        expect(stale.status).toBe(409);
        expect(await stale.json()).toEqual({ error: "Battle changed." });
    });
});
