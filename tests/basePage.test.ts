import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, test, vi } from "vitest";

class Option {
    value = "";
    textContent = "";
    dataset: Record<string, string> = {};
}

class Select {
    options: Option[] = [];
    listeners: Record<string, () => void> = {};
    get value() { return this.options[0]?.value ?? ""; }
    get selectedOptions() { return this.options.slice(0, 1); }
    replaceChildren() { this.options = []; }
    append(option: Option) { this.options.push(option); }
    addEventListener(event: string, callback: () => void) { this.listeners[event] = callback; }
}

class Form {
    elements = { asset: new Select(), quantity: { value: "1" } };
    button = { disabled: true };
    listeners: Record<string, (event: { preventDefault(): void }) => Promise<void>> = {};
    querySelector() { return this.button; }
    addEventListener(event: string, callback: (event: { preventDefault(): void }) => Promise<void>) { this.listeners[event] = callback; }
}

test("profile base tab displays separate inventories and refreshes after a transfer", async () => {
    const deposit = new Form();
    const withdraw = new Form();
    const status = { textContent: "" };
    const capacity = { textContent: "" };
    const nodes = { "#baseDeposit": deposit, "#baseWithdraw": withdraw, "#baseStatus": status, "#baseCapacity": capacity };
    const document = { querySelector: (selector: keyof typeof nodes) => nodes[selector], createElement: () => new Option() };
    let money = 20;
    const fetch = vi.fn(async (_url: string, options?: { method?: string; body?: string }) => {
        if (options?.method === "POST") { money -= JSON.parse(options.body ?? "{}").quantity; return { ok: true, json: async () => ({ ok: true }) }; }
        return { ok: true, json: async () => ({
            limits: { items: 50, money: 50000, companions: 5 },
            player: { money, items: [], companions: [{ id: "8", name: "Scout", gender: "F", potential: { HP: 12 } }] },
            base: { money: 20 - money, items: [], companions: [] },
        }) };
    });
    const context = createContext({ document, fetch, window: {} as { loadProfileBase?: () => Promise<void> } });
    runInContext(readFileSync("public/scripts/base.js", "utf8"), context);
    expect(fetch).not.toHaveBeenCalled();
    await runInContext("window.loadProfileBase()", context);
    expect(deposit.elements.asset.options).toHaveLength(2);
    expect(deposit.elements.asset.options[1].textContent).toContain("Scout · #8 · F · HP 12");
    expect(withdraw.button.disabled).toBe(true);
    deposit.elements.quantity.value = "5";
    await deposit.listeners.submit({ preventDefault() {} });
    expect(fetch).toHaveBeenCalledWith("/api/base/transfer", expect.objectContaining({
        body: JSON.stringify({ direction: "deposit", kind: "money", key: "", quantity: 5 }),
    }));
    expect(capacity.textContent).toContain("Money: 5/50,000");
    expect(status.textContent).toBe("Sent to your base.");
    expect(withdraw.button.disabled).toBe(false);
});
