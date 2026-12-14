import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, test, vi } from "vitest";

test("slows lobby-list polling, keeps active polling fast and refreshes on visibility", () => {
    const source = readFileSync("public/scripts/lobbies.js", "utf8");
    const start = source.indexOf("  window.setInterval(() => {", source.indexOf("// Polling"));
    const end = source.indexOf("  window.setInterval(updateTimer", start);
    const polling = source.slice(start, end);
    const callbacks: (() => void)[] = [];
    const listeners: Record<string, () => void> = {};
    const poll = vi.fn();
    let now = 1_000;
    class Clock { static now() { return now; } }
    const context = createContext({
        Date: Clock,
        document: {
            hidden: false,
            addEventListener: (event: string, handler: () => void) => { listeners[event] = handler; },
        },
        window: { setInterval: (callback: () => void) => callbacks.push(callback) },
        poll,
    });
    runInContext(`
        const POLL_MS = 1000;
        const LIST_POLL_MS = 5000;
        let current = null, busy = false, lastPollAt = 0;
        ${polling}
    `, context);

    now = 5_000;
    callbacks[0]();
    expect(poll).toHaveBeenCalledOnce();
    now = 6_000;
    runInContext('current = { id: "active" }', context);
    callbacks[0]();
    expect(poll).toHaveBeenCalledTimes(2);
    context.document.hidden = true;
    now = 7_000;
    callbacks[0]();
    expect(poll).toHaveBeenCalledTimes(2);
    context.document.hidden = false;
    listeners.visibilitychange();
    expect(poll).toHaveBeenCalledTimes(3);
});
