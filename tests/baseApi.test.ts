import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

vi.mock("../src/auth.js", () => ({ loadSession: vi.fn(async (cookie?: string) => cookie ? { id: "alice" } : null) }));
vi.mock("../src/baseStorage.js", () => {
    class BaseError extends Error { constructor(message: string, public readonly status = 400) { super(message); } }
    return { BaseError, getBase: vi.fn(async () => ({ base: {} })), transferBase: vi.fn(async () => {}) };
});

import router from "../src/api/routes/base.js";
import { transferBase } from "../src/baseStorage.js";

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
});
