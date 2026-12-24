import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, test, vi } from "vitest";

test("loads the balance and resumes blackjack when the beta-only bet input is removed", async () => {
    const inputs = new Map(["#plinkoBet", "#bjBet", "#billsBet"].map(selector =>
        [selector, { value: "", addEventListener: vi.fn(), dispatchEvent: vi.fn() }]));
    const context = createContext({
        $: (selector: string) => inputs.get(selector) ?? null,
        authReady: Promise.resolve({ user: { id: "1" } }),
        updateTotals: vi.fn(),
        loadMultipliers: vi.fn(async () => undefined),
        refreshBalance: vi.fn(async () => undefined),
        window: { resumeBlackjack: vi.fn(), location: { replace: vi.fn() } },
    });
    const script = readFileSync("public/scripts/casino.js", "utf8");
    runInContext(script.slice(script.indexOf("// Bets are whole numbers only")), context);
    await vi.waitFor(() => expect(context.window.resumeBlackjack).toHaveBeenCalledOnce());
    expect(context.refreshBalance).toHaveBeenCalledOnce();
    for (const input of inputs.values()) expect(input.addEventListener).toHaveBeenCalledTimes(2);
});
