import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

const origin = "https://ledger.example";
const source = readFileSync("public/scripts/error-report.js", "utf8");

function createReporter({ online = true, readyState = "loading", stored = new Map<string, string>() } = {}) {
    const listeners = new Map<string, (event: unknown) => void>();
    const fetch = vi.fn((_url: string, _options: { body: string }) => Promise.reject(new Error("offline")));
    const reload = vi.fn();
    const notices: unknown[] = [];
    const element = () => ({ style: {}, setAttribute: vi.fn(), addEventListener: vi.fn(), append: vi.fn() });
    const window = {
        location: { origin, pathname: "/casino", search: "?id=secret", reload }, fetch,
        navigator: { onLine: online },
        document: { readyState, createElement: element, body: { append: (notice: unknown) => { notices.push(notice); } } },
        sessionStorage: {
            getItem: (key: string) => stored.get(key) ?? null,
            setItem: (key: string, value: string) => { stored.set(key, value); },
            removeItem: (key: string) => { stored.delete(key); },
        },
        addEventListener: (name: string, listener: (event: unknown) => void) => { listeners.set(name, listener); },
    };
    runInContext(source, createContext({ window }));
    return {
        fetch, reload, notices, stored,
        failToLoad: (src = `${origin}/scripts/players.js?v=abc`, tagName = "SCRIPT") => listeners.get("error")!({ target: { tagName, src } }),
        load: () => listeners.get("load")!({}),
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

    test("names a script that did not load, reloads once and ignores the crashes it causes", () => {
        const page = createReporter();
        page.failToLoad();
        page.failToLoad(`${origin}/scripts/profile.js`);
        page.crash();
        page.reject({ name: "Error", message: "x", stack: `Error: x\n    at ${origin}/scripts/home.js:1:1` });
        page.load();
        expect(page.bodies()).toEqual([{
            page: "/casino", message: "players.js failed to load", script: "players.js", line: 0, column: 0, stack: "",
        }]);
        expect(page.reload).toHaveBeenCalledOnce();
        expect(page.notices).toHaveLength(0);

        const second = createReporter({ stored: page.stored });
        second.failToLoad();
        second.failToLoad(`${origin}/scripts/profile.js`);
        expect(second.reload).not.toHaveBeenCalled();
        expect(second.notices).toHaveLength(1);
        expect(second.bodies().map(body => body.script)).toEqual(["players.js", "profile.js"]);

        const working = createReporter({ stored: page.stored });
        working.load();
        expect(page.stored.size).toBe(0);
    });

    test.each([{ online: false }, { readyState: "complete" }])("shows the message without reloading when %o", options => {
        const page = createReporter(options);
        page.failToLoad();
        expect(page.reload).not.toHaveBeenCalled();
        expect(page.notices).toHaveLength(1);
    });

    test("ignores pictures and scripts from elsewhere that do not load", () => {
        const page = createReporter();
        page.failToLoad(`${origin}/images/a.png`, "IMG");
        page.failToLoad("https://other.example/scripts/x.js");
        expect(page.fetch).not.toHaveBeenCalled();
        expect(page.reload).not.toHaveBeenCalled();
        expect(page.notices).toHaveLength(0);
    });
});
