import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({ hits: 0, query: vi.fn(async (_sql: string, _values: unknown[]) => ({ rows: [] })) }));
vi.mock("../src/core/database.js", () => ({
    getPool: () => ({ query: state.query }),
    getCache: () => {
        const multi = { incr: () => multi, expire: () => multi, exec: async () => [++state.hits, 1] };
        return { multi: () => multi };
    },
}));

import clientErrorsRouter from "../src/api/clientErrors.js";
import { ALERT_WINDOW_MS, createClientErrorAlerts, MAX_ALERTS_PER_WINDOW, parseClientError, REPEAT_ALERT_MS } from "../src/core/clientErrors.js";

const report = {
    page: "/casino", message: "TypeError: input is null", script: "casino.js", line: 120, column: 7,
    stack: "TypeError: input is null\n    at start (/scripts/casino.js:120:7)",
};

describe("client error reports", () => {
    test("accepts a valid report and flattens its message", () => {
        expect(parseClientError(report)).toEqual(report);
        expect(parseClientError({ ...report, message: " a\n b " })?.message).toBe("a b");
    });

    test.each([
        null, "text", {}, { ...report, page: "https://other.example" }, { ...report, page: "/casino?id=7" },
        { ...report, message: " " }, { ...report, message: "x".repeat(501) }, { ...report, script: "../casino.js" },
        { ...report, line: "120" }, { ...report, column: -1 }, { ...report, stack: "x".repeat(2001) },
        { ...report, stack: "a\0b" },
    ])("rejects invalid report %#", body => {
        expect(parseClientError(body)).toBeNull();
    });
});

describe("client error alerts", () => {
    test("groups the same script line and counts repeats in the next alert", () => {
        const next = createClientErrorAlerts();
        expect(next(report, 0)).toEqual({
            source: "web", kind: "page_error", level: "error", title: "casino.js:120 crashed on /casino",
            body: `TypeError: input is null\nAt casino.js:120:7 on /casino\n\n${report.stack}`,
        });
        expect(next({ ...report, message: "input is null" }, 1)).toBeNull();
        expect(next(report, REPEAT_ALERT_MS - 1)).toBeNull();
        expect(next(report, REPEAT_ALERT_MS)?.body).toContain("Reported 2 more times since the last alert.");
    });

    test("limits distinct alerts and reports a held-back error once there is room", () => {
        const next = createClientErrorAlerts();
        const at = (line: number, now: number) => next({ ...report, line }, now);
        for (let line = 1; line < MAX_ALERTS_PER_WINDOW; line++) expect(at(line, 0)?.body).not.toContain("Alert limit reached");
        expect(at(MAX_ALERTS_PER_WINDOW, 0)?.body).toContain("Alert limit reached");
        for (let line = 100; line < 300; line++) expect(at(line, 1)).toBeNull();
        expect(at(100, ALERT_WINDOW_MS)).not.toBeNull();
    });

    test("says when a script did not load instead of giving a line", () => {
        const failure = { ...report, page: "/profile/12345", message: "players.js failed to load", script: "players.js", line: 0, column: 0, stack: "" };
        expect(createClientErrorAlerts()(failure, 0)).toMatchObject({
            title: "players.js failed to load on /profile/:id", body: "players.js failed to load\nOn /profile/12345",
        });
        expect(createClientErrorAlerts()({ ...failure, message: "Script error." }, 0)?.title).toBe("players.js:0 crashed on /profile/:id");
    });

    test("hides ids in the title", () => {
        expect(createClientErrorAlerts()({ ...report, page: "/profile/12345" }, 0)?.title).toBe("casino.js:120 crashed on /profile/:id");
    });
});

describe("client error endpoint", () => {
    let server: Server;
    let url: string;
    beforeAll(async () => {
        const app = express();
        app.use("/api/client-errors", clientErrorsRouter);
        server = app.listen(0);
        await new Promise<void>(resolve => server.once("listening", resolve));
        url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/client-errors`;
    });
    afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });
    beforeEach(() => { state.hits = 0; state.query.mockClear(); });

    const post = (body: unknown, type = "application/json") => fetch(url, {
        method: "POST", headers: { "Content-Type": type }, body: JSON.stringify(body),
    });

    test("records one event for repeated reports", async () => {
        expect((await post(report)).status).toBe(204);
        expect((await post(report)).status).toBe(204);
        expect(state.query).toHaveBeenCalledOnce();
        expect(state.query.mock.calls[0][1].slice(0, 4)).toEqual(["web", "page_error", "error", "casino.js:120 crashed on /casino"]);
    });

    test("rejects invalid, non-JSON and oversized bodies", async () => {
        expect((await post({ ...report, script: "evil" })).status).toBe(400);
        expect((await post(report, "text/plain")).status).toBe(400);
        expect((await post({ ...report, extra: "x".repeat(20_000) })).status).toBe(413);
        expect(state.query).not.toHaveBeenCalled();
    });

    test("limits reports per client", async () => {
        state.hits = 10;
        expect((await post({ ...report, line: 999 })).status).toBe(429);
        expect(state.query).not.toHaveBeenCalled();
    });
});
