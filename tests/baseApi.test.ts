import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

vi.mock("../src/web/auth.js", () => ({ loadSession: vi.fn(async (cookie?: string) => cookie ? { id: "alice" } : null) }));
vi.mock("../src/game/base/baseStorage.js", () => {
    class BaseError extends Error { constructor(message: string, public readonly status = 400) { super(message); } }
    return { BaseError, getBase: vi.fn(async () => ({ base: {} })), transferBase: vi.fn(async () => {}), changeBaseBuilding: vi.fn(async () => {}), breedBaseCompanions: vi.fn(async () => ({ success: true })), changeBaseFarm: vi.fn(async () => ({ feed: 3 })), accelerateBaseEgg: vi.fn(async () => {}) };
});

import router from "../src/api/routes/base.js";
import { accelerateBaseEgg, breedBaseCompanions, changeBaseBuilding, changeBaseFarm, transferBase } from "../src/game/base/baseStorage.js";

let server: Server;
let url: string;
beforeAll(async () => {
    const app = express();
    app.use("/api/base", router);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test address");
    url = `http://127.0.0.1:${address.port}/api/base`;
});
afterAll(async () => { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); });

describe("base API", () => {
    test("egg acceleration validates input, requires request protection, and uses the logged-in owner", async () => {
        expect((await fetch(`${url}/egg`, { method: "POST" })).status).toBe(401);
        expect((await fetch(`${url}/egg`, { method: "POST", headers: { Cookie: "session", "Content-Type": "application/json" }, body: "{}" })).status).toBe(400);
        const headers = { Cookie: "session", "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" };
        expect((await fetch(`${url}/egg`, { method: "POST", headers, body: JSON.stringify({ eggId: 1, itemKey: "hatch_crystal_common" }) })).status).toBe(400);
        expect(accelerateBaseEgg).not.toHaveBeenCalled();
        expect((await fetch(`${url}/egg`, { method: "POST", headers, body: JSON.stringify({ eggId: "1", itemKey: "hatch_crystal_common", user: "bob" }) })).status).toBe(200);
        expect(accelerateBaseEgg).toHaveBeenCalledWith("alice", "1", "hatch_crystal_common");
    });
    test("requires authentication and protects mutations", async () => {
        expect((await fetch(url)).status).toBe(401);
        expect((await fetch(`${url}/transfer`, { method: "POST", headers: { Cookie: "session", "Content-Type": "application/json" }, body: "{}" })).status).toBe(400);
        expect(transferBase).not.toHaveBeenCalled();
    });
    test("uses the authenticated player and rejects malformed transfers", async () => {
        const headers = { Cookie: "session", "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" };
        expect((await fetch(`${url}/transfer`, { method: "POST", headers, body: JSON.stringify({ direction: "deposit", kind: "money", key: "", quantity: "1" }) })).status).toBe(400);
        const input = { direction: "deposit", kind: "money", key: "", quantity: 1 };
        expect((await fetch(`${url}/transfer`, { method: "POST", headers, body: JSON.stringify({ ...input, user: "bob" }) })).status).toBe(200);
        expect(transferBase).toHaveBeenCalledWith("alice", input);
    });
    test("protects building actions and uses the authenticated owner", async () => {
        expect((await fetch(`${url}/building`, { method: "POST", headers: { Cookie: "session", "Content-Type": "application/json" }, body: "{}" })).status).toBe(400);
        const headers = { Cookie: "session", "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" };
        expect((await fetch(`${url}/building`, { method: "POST", headers, body: JSON.stringify({ action: "build", slot: "1", kind: "bank" }) })).status).toBe(400);
        expect((await fetch(`${url}/building`, { method: "POST", headers, body: JSON.stringify({ action: "build", slot: 1, kind: "bank", user: "bob" }) })).status).toBe(200);
        expect(changeBaseBuilding).toHaveBeenCalledWith("alice", "build", 1, "bank");
    });
    test("validates breeding requests and uses the authenticated owner", async () => {
        const headers = { Cookie: "session", "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" };
        expect((await fetch(`${url}/breeding`, { method: "POST", headers, body: JSON.stringify({ maleId: 1, femaleId: "2" }) })).status).toBe(400);
        const ok = await fetch(`${url}/breeding`, { method: "POST", headers, body: JSON.stringify({ maleId: "1", femaleId: "2", user: "bob" }) });
        expect(ok.status).toBe(200);
        expect(await ok.json()).toEqual({ ok: true, success: true });
        expect(breedBaseCompanions).toHaveBeenCalledWith("alice", "1", "2");
    });
    test("validates farm requests and uses the authenticated owner", async () => {
        const headers = { Cookie: "session", "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" };
        expect((await fetch(`${url}/farm`, { method: "POST", headers, body: JSON.stringify({ action: "plant" }) })).status).toBe(400);
        expect((await fetch(`${url}/farm`, { method: "POST", headers, body: JSON.stringify({ action: "harvest", user: "bob" }) })).status).toBe(200);
        expect(changeBaseFarm).toHaveBeenCalledWith("alice", "harvest", undefined);
    });
});
