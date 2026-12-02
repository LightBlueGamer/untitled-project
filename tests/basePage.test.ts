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
            serverNow: new Date().toISOString(),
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

test("building plots show construction choices and submit confirmed actions", async () => {
    const forms = {
        "#baseDepositMoney": new Form(false, true), "#baseWithdrawMoney": new Form(false, true),
        "#baseDeposit": new Form(true, true), "#baseWithdraw": new Form(true, true),
        "#baseWithdrawCompanion": new Form(true, false),
    };
    const listeners: Record<string, (event: object) => Promise<void>> = {};
    const buildingsNode = {
        innerHTML: "", textContent: "",
        addEventListener: (event: string, handler: (event: object) => Promise<void>) => { listeners[event] = handler; },
    };
    const nodes = {
        ...forms, "#baseBuildings": buildingsNode, "#baseStatus": { textContent: "" },
        "#baseMoneyCapacity": { textContent: "" }, "#baseItemCapacity": { textContent: "" },
        "#baseCompanionCapacity": { textContent: "" }, "#baseWalletBalance": { textContent: "" },
        "#baseStoredBalance": { textContent: "" }, "#baseBuildingChoice-1": { value: "bank" },
    };
    const document = { querySelector: (selector: keyof typeof nodes) => nodes[selector], createElement: () => new Option() };
    let built = false;
    let fail = false;
    const fetch = vi.fn(async (_url: string, options?: { method?: string; body?: string }) => {
        if (options?.method === "POST") {
            if (fail) return { ok: false, json: async () => ({ error: "Withdraw stored assets first." }) };
            built = true;
            return { ok: true, json: async () => ({}) };
        }
        return { ok: true, json: async () => ({
            serverNow: new Date().toISOString(),
            limits: { items: 50, money: 50000, companions: 5 },
            player: { money: 0, items: [], companions: [] },
            base: { money: built ? 5000 : 25000, items: [], companions: [] },
            buildingOptions: { bank: { name: "Bank", cost: 20000, minutes: 30, description: "Earn interest." },
                hatchery: { name: "Hatchery", cost: 25000, minutes: 30, description: "Breed one pair and hold up to two eggs." } },
            buildings: built ? [{ slot: 1, kind: "bank", complete: false, readyAt: "2099-01-01T00:00:00Z" }] : [],
        }) };
    });

    const confirm = vi.fn(() => true);
    const context = createContext({ document, fetch, window: {
        confirm, clearTimeout: vi.fn(), setTimeout: vi.fn(), clearInterval: vi.fn(), setInterval: vi.fn(),
    } });
    runInContext(readFileSync("public/scripts/base.js", "utf8"), context);
    await runInContext("window.loadProfileBase()", context);
    expect(buildingsNode.innerHTML).toContain("Empty plot");
    expect(buildingsNode.innerHTML).toContain("Hatchery");
    expect(buildingsNode.innerHTML).toContain("Breed one pair and hold up to two eggs");
    const button = { dataset: { baseBuildingAction: "build", slot: "1" } };
    await listeners.click({ target: { closest: () => button } });
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("$20,000"));
    expect(fetch).toHaveBeenCalledWith("/api/base/building", expect.objectContaining({
        body: JSON.stringify({ action: "build", slot: 1, kind: "bank" }),
    }));
    expect(buildingsNode.innerHTML).toContain("Under construction");
    expect(nodes["#baseStatus"].textContent).toBe("Bank construction started.");
    fail = true;
    const remove = { dataset: { baseBuildingAction: "demolish", slot: "1", kind: "bank" } };
    await listeners.click({ target: { closest: () => remove } });
    expect(nodes["#baseStatus"].textContent).toBe("Withdraw stored assets first.");
    expect(buildingsNode.innerHTML).toContain("Under construction");
});

test("hatchery assigns stored companions and prevents withdrawing an assigned pair", async () => {
    const forms = {
        "#baseDepositMoney": new Form(false, true), "#baseWithdrawMoney": new Form(false, true),
        "#baseDeposit": new Form(true, true), "#baseWithdraw": new Form(true, true),
        "#baseWithdrawCompanion": new Form(true, false),
    };
    const handlers: Record<string, (event: object) => Promise<void>> = {};
    const hatchery = {
        innerHTML: "", classList: { toggle: vi.fn() },
        addEventListener: (event: string, handler: (event: object) => Promise<void>) => { handlers[event] = handler; },
    };
    const buildings = { innerHTML: "", addEventListener: vi.fn() };
    const nodes = {
        ...forms, "#baseBuildings": buildings, "#baseHatchery": hatchery, "#baseStatus": { textContent: "" },
        "#baseMoneyCapacity": { textContent: "" }, "#baseItemCapacity": { textContent: "" },
        "#baseCompanionCapacity": { textContent: "" }, "#baseWalletBalance": { textContent: "" },
        "#baseStoredBalance": { textContent: "" }, "#baseBreedingMale": { value: "1" }, "#baseBreedingFemale": { value: "2" },
        "#baseEggItem-3": { value: "hatch_crystal_common" },
    };
    const document = { querySelector: (selector: keyof typeof nodes) => nodes[selector], createElement: () => new Option() };
    let assigned = false;
    let accelerated = false;
    const fetch = vi.fn(async (_url: string, options?: { method?: string; body?: string }) => {
        if (options?.method === "POST") {
            if (_url === "/api/base/egg") accelerated = true;
            else assigned = true;
            return { ok: true, json: async () => ({}) };
        }
        return { ok: true, json: async () => ({
            serverNow: new Date().toISOString(),
            limits: { items: 50, money: 50000, companions: 5 }, player: { money: 0, items: [], companions: [] },
            base: { money: 0, items: [], companions: [
                { id: "1", name: "Scout", gender: "M", potential: { HP: 12 } },
                { id: "2", name: "Scout", gender: "F", potential: { HP: 15 } },
            ] },
            buildingOptions: { hatchery: { name: "Hatchery", cost: 25000, minutes: 30, description: "Breeding" } },
            buildings: [{ slot: 1, kind: "hatchery", complete: true, readyAt: "2020-01-01T00:00:00Z" }],
            breeding: {
                pair: assigned ? { maleId: "1", femaleId: "2", paused: false, nextAttemptAt: "2099-01-01T00:00:00Z" } : null,
                eggs: accelerated ? [] : [{ id: "3", readyAt: "2099-01-01T00:00:00Z" }],
                hatchItems: accelerated ? [] : [{ key: "hatch_crystal_common", name: "Common Hatch Crystal", hours: 1, quantity: 1 }],
            },
        }) };
    });
    const refreshProfile = vi.fn();
    const context = createContext({ document, fetch, window: {
        refreshProfileAfterBaseTransfer: refreshProfile,
        clearTimeout: vi.fn(), setTimeout: vi.fn(), clearInterval: vi.fn(), setInterval: vi.fn(),
    } });
    runInContext(readFileSync("public/scripts/base.js", "utf8"), context);
    await runInContext("window.loadProfileBase()", context);
    expect(hatchery.innerHTML).toContain("Choose a breeding pair");
    const button = { dataset: { breedingAction: "assign" } };
    await handlers.click({ target: { closest: () => button } });
    expect(fetch).toHaveBeenCalledWith("/api/base/breeding", expect.objectContaining({
        body: JSON.stringify({ action: "assign", maleId: "1", femaleId: "2" }),
    }));
    expect(hatchery.innerHTML).toContain("Breeding pair");
    expect(forms["#baseWithdrawCompanion"].button.disabled).toBe(true);
    expect(nodes["#baseStatus"].textContent).toBe("Breeding pair assigned.");
    expect(hatchery.innerHTML).toContain("Common Hatch Crystal");
    const accelerate = { dataset: { breedingAction: "accelerate", eggId: "3" } };
    await handlers.click({ target: { closest: () => accelerate } });
    expect(fetch).toHaveBeenCalledWith("/api/base/egg", expect.objectContaining({
        body: JSON.stringify({ eggId: "3", itemKey: "hatch_crystal_common" }),
    }));
    expect(hatchery.innerHTML).not.toContain('data-breeding-action="accelerate"');
    expect(refreshProfile).toHaveBeenCalledOnce();
    expect(nodes["#baseStatus"].textContent).toBe("Hatch Crystal used.");
});

test("breeding attempt countdown ticks, refreshes after an attempt, and stops when paused", async () => {
    vi.useFakeTimers();
    try {
        vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
        const serverOffset = 60 * 60 * 1000;
        const serverStart = Date.now() + serverOffset;
        const firstAttempt = serverStart + 3000;
        class Hatchery {
            html = "";
            countdowns: { dataset: { baseCountdown: string; readyAt: string }; textContent: string }[] = [];
            classList = { toggle: vi.fn() };
            addEventListener() {}
            set innerHTML(value: string) {
                this.html = value;
                this.countdowns = Array.from(value.matchAll(/data-base-countdown="([^"]+)" data-ready-at="([^"]+)" aria-live="off">([^<]+)<\/span>/g), match => ({
                    dataset: { baseCountdown: match[1], readyAt: match[2] }, textContent: match[3],
                }));
            }
            get innerHTML() { return this.html; }
            querySelectorAll() { return this.countdowns; }
        }
        const forms = {
            "#baseDepositMoney": new Form(false, true), "#baseWithdrawMoney": new Form(false, true),
            "#baseDeposit": new Form(true, true), "#baseWithdraw": new Form(true, true),
            "#baseWithdrawCompanion": new Form(true, false),
        };
        const buildings = { innerHTML: "", addEventListener: vi.fn(), querySelectorAll: () => [] };
        const hatchery = new Hatchery();
        const nodes = {
            ...forms, "#baseBuildings": buildings, "#baseHatchery": hatchery, "#baseStatus": { textContent: "" },
            "#baseMoneyCapacity": { textContent: "" }, "#baseItemCapacity": { textContent: "" },
            "#baseCompanionCapacity": { textContent: "" }, "#baseWalletBalance": { textContent: "" },
            "#baseStoredBalance": { textContent: "" }, "#profilePanel-base": { classList: { contains: () => false } },
        };
        const document = { querySelector: (selector: keyof typeof nodes) => nodes[selector], createElement: () => new Option() };
        let paused = false;
        const fetch = vi.fn(async () => ({ ok: true, json: async () => ({
            serverNow: new Date(Date.now() + serverOffset).toISOString(),
            limits: { items: 50, money: 50000, companions: 5 },
            player: { money: 0, items: [], companions: [] },
            base: { money: 0, items: [], companions: [] },
            buildingOptions: { hatchery: { name: "Hatchery", description: "Breeding" } },
            buildings: [{ slot: 1, kind: "hatchery", complete: true, readyAt: "2020-01-01T00:00:00Z" }],
            breeding: { pair: { maleId: "1", femaleId: "2", paused,
                nextAttemptAt: paused ? null : new Date(firstAttempt + (Date.now() + serverOffset >= firstAttempt ? 1800000 : 0)).toISOString() }, eggs: [] },
        }) }));
        const context = createContext({ document, fetch, Date, window: { setTimeout, clearTimeout, setInterval, clearInterval } });
        runInContext(readFileSync("public/scripts/base.js", "utf8"), context);
        await runInContext("window.loadProfileBase()", context);
        expect(hatchery.innerHTML).toContain("Breeding attempt <span");
        expect(hatchery.countdowns[0].textContent).toBe("in 0h 0m 3s");
        const timer = hatchery.countdowns[0];
        await vi.advanceTimersByTimeAsync(1000);
        expect(timer.textContent).toBe("in 0h 0m 2s");
        expect(hatchery.countdowns[0]).toBe(timer);
        await vi.advanceTimersByTimeAsync(3000);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(hatchery.countdowns[0].textContent).toBe("in 0h 29m 59s");
        paused = true;
        await runInContext("window.loadProfileBase()", context);
        expect(hatchery.innerHTML).toContain("Breeding is paused while both egg slots are full.");
        expect(hatchery.countdowns).toHaveLength(0);
        expect(vi.getTimerCount()).toBe(0);
    } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
    }
});

test("construction and egg countdowns tick using server time and refresh after a pending transfer", async () => {
    vi.useFakeTimers();
    try {
        vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
        const serverOffset = 60 * 60 * 1000;
        const serverStart = Date.now() + serverOffset;
        const buildingReady = new Date(serverStart + 3000).toISOString();
        const eggReady = new Date(serverStart + 86400000 + 3661000).toISOString();
        class CountdownContainer {
            html = "";
            countdowns: { dataset: { baseCountdown: string; readyAt: string }; textContent: string }[] = [];
            classList = { toggle: vi.fn() };
            addEventListener() {}
            set innerHTML(value: string) {
                this.html = value;
                this.countdowns = Array.from(value.matchAll(/data-base-countdown="([^"]+)" data-ready-at="([^"]+)" aria-live="off">([^<]+)<\/span>/g), match => ({
                    dataset: { baseCountdown: match[1], readyAt: match[2] }, textContent: match[3],
                }));
            }
            get innerHTML() { return this.html; }
            querySelectorAll() { return this.countdowns; }
        }
        const forms = {
            "#baseDepositMoney": new Form(false, true), "#baseWithdrawMoney": new Form(false, true),
            "#baseDeposit": new Form(true, true), "#baseWithdraw": new Form(true, true),
            "#baseWithdrawCompanion": new Form(true, false),
        };
        const buildings = new CountdownContainer();
        const hatchery = new CountdownContainer();
        const nodes = {
            ...forms, "#baseBuildings": buildings, "#baseHatchery": hatchery, "#baseStatus": { textContent: "" },
            "#baseMoneyCapacity": { textContent: "" }, "#baseItemCapacity": { textContent: "" },
            "#baseCompanionCapacity": { textContent: "" }, "#baseWalletBalance": { textContent: "" },
            "#baseStoredBalance": { textContent: "" }, "#profilePanel-base": { classList: { contains: () => false } },
        };
        const document = { querySelector: (selector: keyof typeof nodes) => nodes[selector], createElement: () => new Option() };
        const fetch = vi.fn(async (_url: string, options?: { method?: string }) => ({
            ok: true, json: async () => options?.method === "POST" ? {} : {
                serverNow: new Date(Date.now() + serverOffset).toISOString(),
                limits: { items: 50, money: 50000, companions: 5 },
                player: { money: 10, items: [], companions: [] },
                base: { money: 0, items: [], companions: [] },
                buildingOptions: { bank: { name: "Bank", cost: 20000, minutes: 30, description: "Earn interest." },
                    hatchery: { name: "Hatchery", cost: 25000, minutes: 30, description: "Breeding" } },
                buildings: [
                    { slot: 1, kind: "bank", complete: Date.now() + serverOffset >= Date.parse(buildingReady), readyAt: buildingReady },
                    { slot: 2, kind: "hatchery", complete: true, readyAt: new Date(serverStart - 1000).toISOString() },
                ],
                breeding: { pair: null, eggs: [{ readyAt: eggReady }] },
            },
        }));
        let finishTransfer!: () => void;
        const refreshProfile = () => new Promise<void>(resolve => { finishTransfer = resolve; });
        const context = createContext({ document, fetch, Date, window: {
            setTimeout, clearTimeout, setInterval, clearInterval, refreshProfileAfterBaseTransfer: refreshProfile,
        } });
        runInContext(readFileSync("public/scripts/base.js", "utf8"), context);
        await runInContext("window.loadProfileBase()", context);
        expect(buildings.countdowns[0].textContent).toBe("0h 0m 3s remaining");
        expect(hatchery.countdowns[0].textContent).toBe("1d 1h 1m 1s remaining");
        const eggNode = hatchery.countdowns[0];
        await vi.advanceTimersByTimeAsync(1000);
        expect(buildings.countdowns[0].textContent).toBe("0h 0m 2s remaining");
        expect(eggNode.textContent).toBe("1d 1h 1m 0s remaining");
        expect(hatchery.countdowns[0]).toBe(eggNode);

        const transfer = forms["#baseDepositMoney"].listeners.submit({ preventDefault() {} });
        await vi.advanceTimersByTimeAsync(0);
        expect(finishTransfer).toBeDefined();
        await vi.advanceTimersByTimeAsync(3000);
        expect(fetch).toHaveBeenCalledTimes(3);
        finishTransfer();
        await transfer;
        await vi.advanceTimersByTimeAsync(1000);
        expect(fetch).toHaveBeenCalledTimes(4);
        expect(buildings.innerHTML).toContain('class="base-building-status">Ready');
        expect(vi.getTimerCount()).toBe(2);
    } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
    }
});

test("eggs become ready and wait for companion space without repeated refreshes", async () => {
    vi.useFakeTimers();
    try {
        vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
        const forms = {
            "#baseDepositMoney": new Form(false, true), "#baseWithdrawMoney": new Form(false, true),
            "#baseDeposit": new Form(true, true), "#baseWithdraw": new Form(true, true),
            "#baseWithdrawCompanion": new Form(true, false),
        };
        const buildings = { innerHTML: "", addEventListener: vi.fn(), querySelectorAll: () => [] };
        const hatchery = { innerHTML: "", classList: { toggle: vi.fn() }, addEventListener: vi.fn(), querySelectorAll: () => [] };
        const nodes = {
            ...forms, "#baseBuildings": buildings, "#baseHatchery": hatchery, "#baseStatus": { textContent: "" },
            "#baseMoneyCapacity": { textContent: "" }, "#baseItemCapacity": { textContent: "" },
            "#baseCompanionCapacity": { textContent: "" }, "#baseWalletBalance": { textContent: "" },
            "#baseStoredBalance": { textContent: "" }, "#profilePanel-base": { classList: { contains: () => false } },
        };
        const document = { querySelector: (selector: keyof typeof nodes) => nodes[selector], createElement: () => new Option() };
        const fetch = vi.fn(async () => ({ ok: true, json: async () => ({
            serverNow: new Date().toISOString(), limits: { items: 50, money: 50000, companions: 1 },
            player: { money: 0, items: [], companions: [] },
            base: { money: 0, items: [], companions: [{ id: "1", name: "Scout", gender: "M", potential: {} }] },
            buildingOptions: { hatchery: { name: "Hatchery", description: "Breeding" } },
            buildings: [{ slot: 1, kind: "hatchery", complete: true, readyAt: "2020-01-01T00:00:00Z" }],
            breeding: { pair: null, eggs: [{ readyAt: "2026-01-01T00:00:02Z" }] },
        }) }));
        const context = createContext({ document, fetch, Date, window: { setTimeout, clearTimeout, setInterval, clearInterval } });
        runInContext(readFileSync("public/scripts/base.js", "utf8"), context);
        await runInContext("window.loadProfileBase()", context);
        expect(hatchery.innerHTML).toContain("0h 0m 2s remaining");
        await vi.advanceTimersByTimeAsync(3000);
        expect(hatchery.innerHTML).toContain("Ready — waiting for companion space");
        await vi.advanceTimersByTimeAsync(5000);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBe(0);
    } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
    }
});
