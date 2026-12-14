import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

class Element {
    textContent = "";
    value = "";
    className = "";
    type = "";
    src = "";
    alt = "";
    loading = "";
    disabled = false;
    children: Element[] = [];
    classList = { toggle: vi.fn() };
    listeners: Record<string, (event: { preventDefault(): void }) => void> = {};
    get options() { return this.children; }
    append(...children: Element[]) { this.children.push(...children); }
    replaceChildren(...children: Element[]) { this.children = children; }
    addEventListener(event: string, handler: (event: { preventDefault(): void }) => void) { this.listeners[event] = handler; }
}

function clock() {
    let now = 100_000;
    return {
        Date: class Clock extends Date { static now() { return now; } },
        advance: (milliseconds: number) => { now += milliseconds; },
    };
}

describe("trade page", () => {
    test("skips inventory on active polling and backs off idle polling", async () => {
        const nodes: Record<string, Element> = {};
        const documentListeners: Record<string, () => void> = {};
        const document = {
            hidden: false,
            querySelector: (selector: string) => nodes[selector] ??= new Element(),
            createElement: () => new Element(),
            addEventListener: (event: string, handler: () => void) => { documentListeners[event] = handler; },
        };
        const timers: (() => void)[] = [];
        let now = 100_000;
        class Clock extends Date { static now() { return now; } }
        const fetch = vi.fn(async (path: string) => {
            if (path === "/api/auth/me") return { ok: true, json: async () => ({ user: { id: "alice" } }) };
            if (path === "/api/trades") return { ok: true, json: async () => ({ trades: [], claims: [] }) };
            if (path === "/api/trades/inventory") return { ok: true, json: async () => ({ assets: [] }) };
            if (path === "/api/trades/test") return { ok: true, json: async () => ({ trade: {
                id: "test", inviter: "alice", invitee: "bob", status: "active", revision: 1,
                ready_a: false, ready_b: false, confirm_a: false, confirm_b: false,
                expires_at: "2030-01-01", assets: [],
            } }) };
            throw new Error(`Unexpected request: ${path}`);
        });
        const context = createContext({
            document, Date: Clock, fetch, URL, location: { href: "http://localhost/trade?id=test" },
            history: {}, setInterval: (callback: () => void) => { timers.push(callback); }, console,
        });
        runInContext(readFileSync("public/scripts/trade.js", "utf8"), context);
        const counts = (path: string) => fetch.mock.calls.filter(([url]) => url === path).length;
        await vi.waitFor(() => expect(counts("/api/trades/inventory")).toBe(1));
        now += 5_000;
        timers[0]();
        await vi.waitFor(() => expect(counts("/api/trades/test")).toBe(2));
        expect(counts("/api/trades/inventory")).toBe(1);
        document.hidden = true;
        now += 10_000;
        timers[0]();
        expect(counts("/api/trades")).toBe(2);
        document.hidden = false;
        documentListeners.visibilitychange();
        await vi.waitFor(() => expect(counts("/api/trades/inventory")).toBe(2));
    });

    test("shows a Vote Crate added by the other player instead of an undefined lootbox", async () => {
        const nodes: Record<string, Element> = {};
        const document = {
            querySelector: (selector: string) => nodes[selector] ??= new Element(),
            createElement: () => new Element(),
        };
        let offered = false;
        const time = clock();
        let poll: () => void = () => { throw new Error("Polling was not initialized"); };
        const fetch = vi.fn(async (path: string) => {
            let data: object;
            if (path === "/api/auth/me") data = { user: { id: "bob" } };
            else if (path === "/api/trades") data = { trades: [], claims: [] };
            else if (path === "/api/trades/inventory") data = { assets: [] };
            else data = { trade: { id: "test", inviter: "alice", invitee: "bob", status: "active",
                ready_a: false, ready_b: false, confirm_a: false, confirm_b: false, expires_at: "2030-01-01",
                assets: offered ? [{ id: "1", owner_id: "alice", kind: "lootbox", key: "vote-42", quantity: 1,
                    details: { kind: "vote", streak: 7, rarityMultiplier: 1.06 } }] : [] } };
            return { ok: true, json: async () => data };
        });
        const context = createContext({ document, fetch, URL, Date: time.Date, location: { href: "http://localhost/trade?id=test" },
            history: {}, setInterval: (callback: () => void) => { poll = callback; }, console });
        runInContext(readFileSync("public/scripts/trade.js", "utf8"), context);
        await vi.waitFor(() => expect(nodes["#tradeOffers"]?.children).toHaveLength(2));
        offered = true;
        time.advance(5_000);
        poll();
        await vi.waitFor(() => {
            const theirOffer = nodes["#tradeOffers"].children[1];
            expect(theirOffer.children[2].children[0].textContent).toBe("Vote Crate · rarity ×1.06 (offer #1)");
        });
    });

    test("keeps the selected asset through inventory reordering and clears it when removed", async () => {
        const nodes: Record<string, Element> = {};
        const document = {
            querySelector: (selector: string) => nodes[selector] ??= new Element(),
            createElement: () => new Element(),
        };
        let assets = [
            { kind: "item", key: "berries", name: "Berries", quantity: 2 },
            { kind: "item", key: "ore", name: "Ore", quantity: 1 },
        ];

        const fetch = vi.fn(async (path: string) => {
            let data: object;
            if (path === "/api/auth/me") data = { user: { id: "alice" } };
            else if (path === "/api/trades") data = { trades: [], claims: [] };
            else if (path === "/api/trades/inventory") data = { assets };
            else data = { trade: { id: "test", inviter: "alice", invitee: "bob", status: "active",
                ready_a: false, ready_b: false, confirm_a: false, confirm_b: false, expires_at: "2030-01-01", assets: [] } };
            return { ok: true, json: async () => data };
        });
        const context = createContext({
            document, fetch, URL, location: { href: "http://localhost/trade?id=test" }, history: {},
            setInterval: vi.fn(), console,
        });
        runInContext(readFileSync("public/scripts/trade.js", "utf8"), context);
        await vi.waitFor(() => expect(nodes["#tradeAsset"]?.options).toHaveLength(3));
        const select = nodes["#tradeAsset"];
        select.value = "item:berries";
        assets = [...assets].reverse();
        nodes["#tradeActions"].children.find(child => child.textContent === "Refresh")!.listeners.click({ preventDefault() {} });
        await vi.waitFor(() => expect(select.options[1].value).toBe("item:ore"));
        expect(select.value).toBe("item:berries");
        assets = assets.filter(asset => asset.key !== "berries");
        nodes["#tradeActions"].children.find(child => child.textContent === "Refresh")!.listeners.click({ preventDefault() {} });
        await vi.waitFor(() => expect(select.options).toHaveLength(2));
        expect(select.value).toBe("");
    });

    test("keeps invitations pending until the recipient accepts", async () => {
        const nodes: Record<string, Element> = {};
        const document = {
            querySelector: (selector: string) => nodes[selector] ??= new Element(),
            createElement: () => new Element(),
        };
        let state = "none";
        const history = { replaceState: vi.fn() };
        const fetch = vi.fn(async (path: string, options?: { method?: string }) => {
            let data: object;
            if (path === "/api/auth/me") data = { user: { id: "alice" } };
            else if (path.startsWith("/api/trades/players")) data = { players: [{ id: "bob", name: "Bob" }] };
            else if (path === "/api/trades" && options?.method === "POST") { state = "invited"; data = { id: "test" }; }
            else if (path === "/api/trades") data = { claims: [], trades: state === "none" ? [] : [
                { id: "test", inviter: "alice", invitee: "bob", status: state },
            ] };
            else throw new Error(`Unexpected request: ${path}`);
            return { ok: true, json: async () => data };
        });
        const context = createContext({ document, fetch, URL, location: { href: "http://localhost/trade" },
            history, setInterval: vi.fn(), console });
        runInContext(readFileSync("public/scripts/trade.js", "utf8"), context);
        await vi.waitFor(() => expect(nodes["#tradeList"]?.children).toHaveLength(1));
        nodes["#tradeSearch"].listeners.submit({ preventDefault() {} });
        await vi.waitFor(() => expect(nodes["#tradePlayers"]?.children).toHaveLength(1));
        nodes["#tradePlayers"].children[0].children[0].listeners.click({ preventDefault() {} });
        await vi.waitFor(() => expect(state).toBe("invited"));
        await vi.waitFor(() => expect(nodes["#tradeList"].children[0].children[0].children[0].textContent).toContain("Invitation sent"));
        expect(history.replaceState).not.toHaveBeenCalled();
        expect(nodes["#tradePanel"].classList.toggle).toHaveBeenLastCalledWith("hidden", true);
        expect(nodes["#tradeList"].children[0].children[1].children[0].textContent).toBe("Cancel invitation");
    });

    test("accepts incoming invitations and submits money separately from asset selection", async () => {
        const nodes: Record<string, Element> = {};
        const document = {
            querySelector: (selector: string) => nodes[selector] ??= new Element(),
            createElement: () => new Element(),
        };
        let state = "invited";
        const history = { replaceState: vi.fn() };
        const fetch = vi.fn(async (path: string, _options?: { method?: string; body?: string }) => {
            let data: object;
            if (path === "/api/auth/me") data = { user: { id: "bob" } };
            else if (path === "/api/trades") data = { claims: [], trades: [{ id: "test", inviter: "alice", invitee: "bob", status: state }] };
            else if (path === "/api/trades/test/accept") { state = "active"; data = { ok: true }; }
            else if (path === "/api/trades/test/add") data = { ok: true };
            else if (path === "/api/trades/inventory") data = { assets: [{ kind: "companion", key: "dewkip", instanceId: "2",
                name: "Dewkip", quantity: 1, imageUrl: "/api/companions/image/dewkip?gender=M",
                thumbnailUrl: "/api/companions/thumbnail/dewkip?gender=M" }] };
            else if (path === "/api/trades/test") data = { trade: { id: "test", inviter: "alice", invitee: "bob", status: state,
                revision: 3, ready_a: false, ready_b: false, confirm_a: false, confirm_b: false, expires_at: "2030-01-01",
                assets: [{ id: "1", owner_id: "alice", kind: "companion", key: "dewkip", quantity: 1,
                    imageUrl: "/api/companions/image/dewkip?gender=M", thumbnailUrl: "/api/companions/thumbnail/dewkip?gender=M",
                    details: { name: "Dewkip", companion: { id: "2", gender: "M", potential: {} } } }] } };
            else throw new Error(`Unexpected request: ${path}`);
            return { ok: true, json: async () => data };
        });
        const context = createContext({ document, fetch, URL, location: { href: "http://localhost/trade" },
            history, setInterval: vi.fn(), console });
        runInContext(readFileSync("public/scripts/trade.js", "utf8"), context);
        await vi.waitFor(() => expect(nodes["#tradeList"]?.children[0]?.children[1]?.children[0]?.textContent).toBe("Accept invitation"));
        expect(nodes["#tradePanel"].classList.toggle).toHaveBeenLastCalledWith("hidden", true);
        nodes["#tradeList"].children[0].children[1].children[0].listeners.click({ preventDefault() {} });
        await vi.waitFor(() => expect(nodes["#tradeAsset"]?.options).toHaveLength(2));
        expect(history.replaceState).toHaveBeenCalledWith(null, "", "/trade?id=test");
        nodes["#tradeAsset"].value = "companion:2";
        nodes["#tradeAsset"].listeners.change({ preventDefault() {} });
        const image = nodes["#tradeAssetPreview"].children[0];
        expect(image.src).toBe("/api/companions/thumbnail/dewkip?gender=M");
        image.listeners.error({ preventDefault() {} });
        expect(image.src).toBe("/api/companions/image/dewkip?gender=M");
        const offerImage = nodes["#tradeOffers"].children[1].children[2].children[0];
        expect(offerImage.src).toBe("/api/companions/thumbnail/dewkip?gender=M");
        offerImage.listeners.error({ preventDefault() {} });
        expect(offerImage.src).toBe("/api/companions/image/dewkip?gender=M");
        document.querySelector("#tradeMoneyAmount").value = "125";
        nodes["#tradeMoney"].listeners.submit({ preventDefault() {} });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/trades/test/add", expect.objectContaining({
            body: JSON.stringify({ revision: 3, kind: "money", key: "money", quantity: 125 }),
        })));
    });

    test("keeps the result visible after an ended trade leaves the list", async () => {
        const nodes: Record<string, Element> = {};
        const document = {
            querySelector: (selector: string) => nodes[selector] ??= new Element(),
            createElement: () => new Element(),
        };
        let state = "active";
        const time = clock();
        let poll: () => void = () => { throw new Error("Polling was not initialized"); };
        const fetch = vi.fn(async (path: string) => {
            let data: object;
            if (path === "/api/auth/me") data = { user: { id: "alice" } };
            else if (path === "/api/trades") data = { claims: [], trades: state === "active"
                ? [{ id: "test", inviter: "alice", invitee: "bob", status: state }] : [] };
            else if (path === "/api/trades/inventory") data = { assets: [] };
            else data = { trade: { id: "test", inviter: "alice", invitee: "bob", status: state,
                ready_a: true, ready_b: true, confirm_a: true, confirm_b: true, expires_at: "2030-01-01", assets: [] } };
            return { ok: true, json: async () => data };
        });
        const context = createContext({ document, fetch, URL, Date: time.Date, location: { href: "http://localhost/trade?id=test" },
            history: {}, setInterval: (callback: () => void) => { poll = callback; }, console });
        runInContext(readFileSync("public/scripts/trade.js", "utf8"), context);
        await vi.waitFor(() => expect(nodes["#tradeSummary"]?.textContent).toContain("active"));
        state = "completed";
        time.advance(5_000);
        poll();
        await vi.waitFor(() => expect(nodes["#tradeSummary"].textContent).toContain("completed"));
        expect(nodes["#tradeList"].children[0].textContent).toBe("No trades.");
        expect(nodes["#tradePanel"].classList.toggle).toHaveBeenLastCalledWith("hidden", false);
    });
});
