import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

const origin = "https://ledger.example";
const source = readFileSync("public/scripts/error-report.js", "utf8");

function createReporter() {
    const listeners = new Map<string, (event: unknown) => void>();
    const fetch = vi.fn((_url: string, _options: { body: string }) => Promise.reject(new Error("offline")));
    const window = {
        location: { origin, pathname: "/casino", search: "?id=secret" }, fetch,
        addEventListener: (name: string, listener: (event: unknown) => void) => { listeners.set(name, listener); },
    };
    runInContext(source, createContext({ window }));
    return {
        fetch,
        crash: (overrides: Record<string, unknown> = {}) => listeners.get("error")!({
            message: "Uncaught TypeError: input is null", filename: `${origin}/scripts/casino.js?v=abc`, lineno: 120, colno: 7,
            error: { name: "TypeError", stack: `TypeError: input is null\n    at start (${origin}/scripts/casino.js?v=abc:120:7)` }, ...overrides,
        }),
        reject: (reason: unknown) => listeners.get("unhandledrejection")!({ reason }),
        bodies: () => fetch.mock.calls.map(call => JSON.parse(call[1].body)),
    };
}

describe("browser error reporter", () => {
    test("reports a crash without the query string, site address or version", () => {
        const page = createReporter();
        page.crash();
        expect(page.fetch.mock.calls[0][0]).toBe("/api/client-errors");
        expect(page.bodies()).toEqual([{
            page: "/casino", message: "TypeError: input is null", script: "casino.js", line: 120, column: 7,
            stack: "TypeError: input is null\n    at start (/scripts/casino.js:120:7)",
        }]);
    });

    test("finds the script position of a rejected promise in Chrome and Firefox stacks", () => {
        const page = createReporter();
        page.reject({ name: "Error", message: "one", stack: `Error: one\n    at async load (${origin}/scripts/home.js?v=abc:10:3)` });
        page.reject({ name: "Error", message: "two", stack: `load@${origin}/scripts/home.js?v=abc:20:5\n` });
        expect(page.bodies().map(body => [body.script, body.line, body.column, body.message]))
            .toEqual([["home.js", 10, 3, "Error: one"], ["home.js", 20, 5, "Error: two"]]);
    });

    test("ignores extensions, other sites and network failures", () => {
        const page = createReporter();
        page.crash({ filename: "", message: "Script error.", error: null });
        page.crash({ filename: "chrome-extension://abc/scripts/x.js" });
        page.crash({ filename: "https://other.example/scripts/x.js" });
        page.crash({ error: { stack: "Error\n    at chrome-extension://abc/inject.js:1:1" } });
        page.reject({ name: "Error", message: "x", stack: "Error: x\n    at https://other.example/scripts/x.js:1:1" });
        page.reject({ name: "TypeError", message: "Failed to fetch", stack: `TypeError\n    at ${origin}/scripts/home.js:1:1` });
        page.reject({ name: "AbortError", message: "stopped", stack: `AbortError\n    at ${origin}/scripts/home.js:1:1` });
        page.reject(undefined);
        page.reject("text");
        expect(page.fetch).not.toHaveBeenCalled();
    });

    test("reports each line once and at most three per page", () => {
        const page = createReporter();
        page.crash();
        page.crash();
        expect(page.fetch).toHaveBeenCalledTimes(1);
        for (let line = 1; line <= 10; line++) page.crash({ lineno: line });
        expect(page.fetch).toHaveBeenCalledTimes(3);
    });
});
