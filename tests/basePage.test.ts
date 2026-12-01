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
    elements: { asset?: Select; quantity?: { value: string } };
    button = { disabled: true };
    listeners: Record<string, (event: { preventDefault(): void }) => Promise<void>> = {};
    constructor(select: boolean, quantity: boolean) {
        this.elements = { ...(select ? { asset: new Select() } : {}), ...(quantity ? { quantity: { value: "1" } } : {}) };
    }
    querySelector() { return this.button; }
    addEventListener(event: string, callback: (event: { preventDefault(): void }) => Promise<void>) { this.listeners[event] = callback; }
}

test("base separates money, items and stored companions, validates transfers and refreshes", async () => {
    const depositMoney = new Form(false, true);
    const withdrawMoney = new Form(false, true);
    const deposit = new Form(true, true);
    const withdraw = new Form(true, true);
    const companion = new Form(true, false);
    const nodes = {
        "#baseDepositMoney": depositMoney, "#baseWithdrawMoney": withdrawMoney,
        "#baseDeposit": deposit, "#baseWithdraw": withdraw, "#baseWithdrawCompanion": companion,
        "#baseStatus": { textContent: "" }, "#baseMoneyCapacity": { textContent: "" },
        "#baseItemCapacity": { textContent: "" }, "#baseCompanionCapacity": { textContent: "" },
        "#baseWalletBalance": { textContent: "" }, "#baseStoredBalance": { textContent: "" },
    };
    const document = { querySelector: (selector: keyof typeof nodes) => nodes[selector], createElement: () => new Option() };
    let money = 20;
    let failed = false;
    const fetch = vi.fn(async (_url: string, options?: { method?: string; body?: string }) => {
        if (options?.method === "POST") {
            if (failed) return { ok: false, json: async () => ({ error: "Storage is full." }) };
            const body = JSON.parse(options.body ?? "{}");
            if (body.kind === "money") money += body.direction === "deposit" ? -body.quantity : body.quantity;
            return { ok: true, json: async () => ({ ok: true }) };
        }
        return { ok: true, json: async () => ({
            limits: { items: 50, money: 50000, companions: 5 },
            player: { money, items: [{ key: "wood", name: "Wood", quantity: 3 }], companions: [{ id: "8", name: "Scout", gender: "F", potential: { HP: 12 } }] },
            base: { money: 20 - money, items: [], companions: [{ id: "9", name: "Guard", gender: "M", potential: { HP: 15 } }] },
        }) };
    });
    const refreshProfile = vi.fn();
    const context = createContext({ document, fetch, window: { refreshProfileAfterBaseTransfer: refreshProfile } });
    runInContext(readFileSync("public/scripts/base.js", "utf8"), context);
    expect(fetch).not.toHaveBeenCalled();
    await runInContext("window.loadProfileBase()", context);
    expect(deposit.elements.asset!.options.map(option => option.value)).toEqual(["wood"]);
    expect(companion.elements.asset!.options[0].textContent).toContain("Guard · #9 · M · HP 15");
    expect(withdraw.button.disabled).toBe(true);
    expect(withdrawMoney.button.disabled).toBe(true);
    depositMoney.elements.quantity!.value = "21";
    await depositMoney.listeners.submit({ preventDefault() {} });
    expect(nodes["#baseStatus"].textContent).toContain("valid available quantity");
    expect(fetch.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(0);
    depositMoney.elements.quantity!.value = "5";
    await depositMoney.listeners.submit({ preventDefault() {} });
    expect(fetch).toHaveBeenCalledWith("/api/base/transfer", expect.objectContaining({
        body: JSON.stringify({ direction: "deposit", kind: "money", key: "", quantity: 5 }),
    }));
    expect(nodes["#baseMoneyCapacity"].textContent).toBe("$5 / $50,000");
    expect(withdrawMoney.button.disabled).toBe(false);
    expect(refreshProfile).toHaveBeenCalledOnce();
    withdrawMoney.elements.quantity!.value = "2";
    await withdrawMoney.listeners.submit({ preventDefault() {} });
    expect(fetch).toHaveBeenCalledWith("/api/base/transfer", expect.objectContaining({
        body: JSON.stringify({ direction: "withdraw", kind: "money", key: "", quantity: 2 }),
    }));
    deposit.elements.quantity!.value = "3";
    await deposit.listeners.submit({ preventDefault() {} });
    expect(fetch).toHaveBeenCalledWith("/api/base/transfer", expect.objectContaining({
        body: JSON.stringify({ direction: "deposit", kind: "item", key: "wood", quantity: 3 }),
    }));
    await companion.listeners.submit({ preventDefault() {} });
    expect(fetch).toHaveBeenCalledWith("/api/base/transfer", expect.objectContaining({
        body: JSON.stringify({ direction: "withdraw", kind: "companion", key: "9", quantity: 1 }),
    }));
    failed = true;
    await deposit.listeners.submit({ preventDefault() {} });
    expect(nodes["#baseStatus"].textContent).toBe("Storage is full.");
    expect(deposit.button.disabled).toBe(false);
});
