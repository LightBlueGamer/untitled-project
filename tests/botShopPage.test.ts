import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

class Element {
    value = "";
    textContent = "";
    innerHTML = "";
    disabled = false;
    tabIndex = 0;
    listeners: Record<string, (event?: unknown) => void> = {};
    classList = { toggle: vi.fn(), add: vi.fn(), remove: vi.fn(), contains: vi.fn(() => false) };
    addEventListener(event: string, handler: (event?: unknown) => void) { this.listeners[event] = handler; }
    setAttribute = vi.fn();
    focus = vi.fn();
    showModal = vi.fn();
    close = vi.fn();
    contains() { return false; }
}

describe("Bot Shop page", () => {
    test("uses listing thumbnails and falls back without changing animated listings", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const log = { error: vi.fn() };
        const context = createContext({
            document: { querySelector: node, activeElement: null }, console: log,
            window: { setInterval: vi.fn(), addEventListener: vi.fn() }, location: { hash: "" },
            authReady: Promise.resolve({ user: null, isDeveloper: false }), encodeURIComponent,
            fetch: vi.fn(async () => ({ ok: true, json: async () => ({ hasMore: false, auctions: [
                { id: "1", title: "Normal", asset: { kind: "companion", name: "One", quantity: 1,
                    imageUrl: "/original", thumbnailUrl: "/thumbnail" }, starting_price: 1, seller_name: "Seller", ends_at: "2030-01-01" },
                { id: "2", title: "Variant", asset: { kind: "companion", name: "Two", quantity: 1,
                    imageUrl: "/animated" }, starting_price: 1, seller_name: "Seller", ends_at: "2030-01-01" },
            ] }) })),
        });
        runInContext(readFileSync("public/scripts/store.js", "utf8"), context);
        await vi.waitFor(() => expect(node("#marketListings").innerHTML).toContain('src="/thumbnail"'));
        expect(node("#marketListings").innerHTML).toContain('data-companion-original="/original"');
        expect(node("#marketListings").innerHTML).toContain('src="/animated"');
        const image = { src: "/thumbnail", dataset: { companionOriginal: "/original" } };
        node("#marketListings").listeners.error({ target: image });
        expect(image.src).toBe("/original");
        expect(image.dataset).toEqual({});
        node("#marketListings").listeners.error({ target: image });
        expect(log.error).toHaveBeenCalledOnce();
    });
    test.each([
        ["guest", null, false],
        ["player", { id: "player" }, false],
        ["developer", { id: "developer" }, true],
    ])("only shows the restock button to the %s", async (_label, user, isDeveloper) => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const context = createContext({
            document: { querySelector: node, activeElement: null },
            window: { setInterval: vi.fn(), addEventListener: vi.fn() },
            location: { hash: "" },
            authReady: Promise.resolve({ user, isDeveloper }),
            fetch: vi.fn(async (url: string) => ({ ok: true, json: async () => url.includes("/account")
                ? { claims: [], notifications: [] } : url.includes("/inventory") ? { assets: [] } : { auctions: [], hasMore: false } })),
            encodeURIComponent,
        });
        runInContext(readFileSync("public/scripts/store.js", "utf8"), context);
        await vi.waitFor(() => expect(node("#refreshBotShop").classList.toggle).toHaveBeenCalledWith("hidden", !isDeveloper));
        expect(readFileSync("public/store.html", "utf8")).toMatch(/id="refreshBotShop" class="[^"]*hidden/);
    });

    test("restocks after confirmation and refreshes the displayed stock", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        let generation = 1;
        const fetch = vi.fn(async (url: string, options?: { method: string }) => {
            if (url === "/api/developer/bot-shop/refresh" && options?.method === "POST") {
                generation++;
                return { ok: true, json: async () => ({ ok: true }) };
            }
            if (url === "/api/bot-shop") return { ok: true, json: async () => ({
                generation: String(generation), nextRefreshAt: "2030-01-01T00:00:00Z",
                items: [{ key: "berries", name: `Stock ${generation}`, rarity: "Common", category: "Consumable", description: "", basePrice: 4, price: 20, quantity: 1 }], resaleItems: [],
            }) };
            if (url.endsWith("/account")) return { ok: true, json: async () => ({ claims: [], notifications: [] }) };
            if (url.endsWith("/inventory")) return { ok: true, json: async () => ({ assets: [] }) };
            return { ok: true, json: async () => ({ auctions: [], hasMore: false }) };
        });
        const confirm = vi.fn(() => true);
        const context = createContext({
            document: { querySelector: node, activeElement: null },
            window: { setInterval: vi.fn(), addEventListener: vi.fn(), confirm },
            location: { hash: "#bot-shop" }, authReady: Promise.resolve({ user: { id: "developer" }, isDeveloper: true }), fetch, encodeURIComponent,
        });
        runInContext(readFileSync("public/scripts/store.js", "utf8"), context);
        await vi.waitFor(() => expect(node("#botShopListings").innerHTML).toContain("Stock 1"));
        node("#refreshBotShop").listeners.click({ currentTarget: node("#refreshBotShop") });
        await vi.waitFor(() => expect(node("#botShopRestockStatus").textContent).toBe("Bot Shop restocked."));
        expect(fetch).toHaveBeenCalledWith("/api/developer/bot-shop/refresh", {
            method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" }, body: "{}",
        });
        expect(node("#botShopListings").innerHTML).toContain("Stock 2");
        expect(fetch.mock.calls.filter(([url]) => url.startsWith("/api/bot-shop/history"))).toHaveLength(0);
        expect(node("#refreshBotShop").disabled).toBe(false);
        confirm.mockReturnValue(false);
        node("#refreshBotShop").listeners.click({ currentTarget: node("#refreshBotShop") });
        expect(generation).toBe(2);
    });

    test("reports a failed restock and re-enables its button", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const context = createContext({
            document: { querySelector: node, activeElement: null },
            window: { setInterval: vi.fn(), addEventListener: vi.fn(), confirm: () => true },
            location: { hash: "" }, authReady: Promise.resolve({ user: null, isDeveloper: false }), encodeURIComponent,
            fetch: vi.fn(async (url: string) => url === "/api/developer/bot-shop/refresh"
                ? { ok: false, status: 403, json: async () => ({ error: "Access denied." }) }
                : { ok: true, json: async () => ({ auctions: [], hasMore: false }) }),
        });
        runInContext(readFileSync("public/scripts/store.js", "utf8"), context);
        node("#refreshBotShop").listeners.click({ currentTarget: node("#refreshBotShop") });
        await vi.waitFor(() => expect(node("#botShopRestockStatus").textContent).toContain("Access denied."));
        expect(node("#refreshBotShop").disabled).toBe(false);
    });

    test("filters stock, preserves sold-out listings, and leaves an empty Mall blank", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const responses: Record<string, object> = {
            "/api/auctions?page=0": { auctions: [], hasMore: false },
            "/api/bot-shop": { generation: "1", nextRefreshAt: "2030-01-01T00:00:00Z", items: [
                { key: "berries", name: "Wild Berries", rarity: "Common", category: "Consumable", description: "Fruit", basePrice: 4, price: 20, quantity: 3 },
                { key: "pick", name: "Iron Pick", rarity: "Rare", category: "Tool", description: "Tool", basePrice: 30, price: 100, quantity: 0 },
            ], resaleItems: [] },
        };
        const context = createContext({
            document: { querySelector: node, activeElement: null },
            window: { setInterval: vi.fn(), addEventListener: vi.fn() },
            location: { hash: "#bot-shop" },
            authReady: Promise.resolve({ user: null }),
            fetch: vi.fn(async (url: string) => ({ ok: true, json: async () => responses[url] })),
            encodeURIComponent,
        });
        runInContext(readFileSync("public/scripts/store.js", "utf8"), context);
        await vi.waitFor(() => expect(node("#botShopListings").innerHTML).toContain("Wild Berries"));
        expect(node("#botShopListings").innerHTML).toContain("Out of stock");
        expect(node("#botShopResaleListings").innerHTML).toBe("");
        const html = readFileSync("public/store.html", "utf8");
        expect(html).toContain('id="mallTab" role="tab"');
        expect(html).toContain('id="mallPanel" class="panel market-section hidden" role="tabpanel" aria-labelledby="mallTab"');
        expect(html).not.toContain("Recent purchases");
        expect(html).not.toContain("Items sold to the bot stay here");
        node("#shopSearch").value = "wild";
        node("#shopSearch").listeners.input();
        expect(node("#botShopListings").innerHTML).toContain("Wild Berries");
        expect(node("#botShopListings").innerHTML).not.toContain("Iron Pick");
        node("#shopSearch").value = "";
        node("#shopRarity").value = "Rare";
        node("#shopType").value = "Tool";
        node("#shopRarity").listeners.input();
        expect(node("#botShopListings").innerHTML).toContain("Iron Pick");
        expect(node("#botShopListings").innerHTML).not.toContain("Wild Berries");
        node("#shopType").value = "Material";
        node("#shopType").listeners.input();
        expect(node("#botShopListings").innerHTML).toContain("No items match");
    });

    test("renders, filters, and purchases player-sold stock independently of rotating stock", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        let resaleQuantity = 3;
        const fetch = vi.fn(async (url: string, options?: { method: string; body: string }) => {
            if (url === "/api/bot-shop/buy-resale" && options?.method === "POST") {
                expect(JSON.parse(options.body)).toEqual({ key: "wild_berries", quantity: 2, price: 4 });
                resaleQuantity -= 2;
                return { ok: true, json: async () => ({ ok: true }) };
            }
            if (url === "/api/bot-shop") return { ok: true, json: async () => ({
                generation: "1", nextRefreshAt: "2030-01-01T00:00:00Z",
                items: [{ key: "fieldstone", name: "Fieldstone", rarity: "Common", category: "Material", description: "", basePrice: 3, price: 30, quantity: 2 }],
                resaleItems: [{ key: "wild_berries", name: "Wild Berries", rarity: "Common", category: "Consumable", description: "", basePrice: 4, price: 4, quantity: resaleQuantity }],
            }) };
            if (url.endsWith("/account")) return { ok: true, json: async () => ({ claims: [], notifications: [] }) };
            if (url.endsWith("/inventory")) return { ok: true, json: async () => ({ assets: [] }) };
            return { ok: true, json: async () => ({ auctions: [], hasMore: false }) };
        });
        const context = createContext({
            document: { querySelector: node, activeElement: null },
            window: { setInterval: vi.fn(), addEventListener: vi.fn() },
            location: { hash: "#mall" }, authReady: Promise.resolve({ user: { id: "buyer" } }), fetch, encodeURIComponent,
        });
        runInContext(readFileSync("public/scripts/store.js", "utf8"), context);
        await vi.waitFor(() => expect(node("#botShopResaleListings").innerHTML).toContain("Wild Berries"));
        expect(node("#botShopResaleListings").innerHTML).toContain("Price: <strong>$4</strong>");
        expect(node("#botShopListings").innerHTML).toContain("Fieldstone");
        node("#mallSearch").value = "wild";
        node("#mallSearch").listeners.input();
        expect(node("#botShopListings").innerHTML).toContain("Fieldstone");
        expect(node("#botShopResaleListings").innerHTML).toContain("Wild Berries");
        node("#mallSearch").value = "stone";
        node("#mallSearch").listeners.input();
        expect(node("#botShopResaleListings").innerHTML).toContain("No items match");
        node("#mallSearch").value = "wild";
        node("#mallSearch").listeners.input();
        const button = { disabled: false };
        const form = {
            dataset: { key: "wild_berries", source: "resale", price: "4" },
            elements: { quantity: { value: "2" } }, querySelector: () => button,
        };
        node("#botShopResaleListings").listeners.submit({
            target: { closest: () => form }, preventDefault: vi.fn(),
        });
        await vi.waitFor(() => expect(node("#mallStatus").textContent).toBe("Purchase complete."));
        expect(node("#botShopResaleListings").innerHTML).toContain("Stock: 1");
        expect(button.disabled).toBe(false);
    });

    test("opens The Mall directly and navigates all store tabs with the keyboard", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const fetch = vi.fn(async (url: string) => ({ ok: true, json: async () => url === "/api/bot-shop"
            ? { generation: "1", nextRefreshAt: "2030-01-01T00:00:00Z", items: [], resaleItems: [] }
            : { auctions: [], hasMore: false } }));
        const context = createContext({
            document: { querySelector: node, activeElement: null },
            window: { setInterval: vi.fn(), addEventListener: vi.fn() },
            location: { hash: "#mall" }, authReady: Promise.resolve({ user: null }), fetch, encodeURIComponent,
        });
        runInContext(readFileSync("public/scripts/store.js", "utf8"), context);
        await vi.waitFor(() => expect(node("#mallStatus").textContent).toBe(""));
        expect(node("#mallTab").setAttribute).toHaveBeenLastCalledWith("aria-selected", "true");
        expect(node("#mallPanel").classList.toggle).toHaveBeenLastCalledWith("hidden", false);
        expect(node("#botShopPanel").classList.toggle).toHaveBeenLastCalledWith("hidden", true);
        node("#mallTab").listeners.keydown({ key: "ArrowRight", preventDefault: vi.fn() });
        expect(node("#auctionTab").focus).toHaveBeenCalled();
        expect(node("#auctionPanel").classList.toggle).toHaveBeenLastCalledWith("hidden", false);
        node("#auctionTab").listeners.keydown({ key: "End", preventDefault: vi.fn() });
        expect(node("#mallTab").focus).toHaveBeenCalled();
        node("#mallTab").listeners.keydown({ key: "ArrowLeft", preventDefault: vi.fn() });
        expect(node("#botShopTab").focus).toHaveBeenCalled();
        expect(node("#botShopPanel").classList.toggle).toHaveBeenLastCalledWith("hidden", false);
    });

    test("opens contribution insights and renders its category and item tree", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const fetch = vi.fn(async (url: string) => ({ ok: true, json: async () => {
            if (url === "/api/bot-shop/contributions") return {
                totalQuantity: "12", categories: [{ name: "Material", quantity: "12", percentage: 100 }],
                contributors: [{
                    playerId: "owner", name: "Ada", quantity: "9", percentage: 75,
                    categories: [{
                        name: "Material", quantity: "9", percentage: 75,
                        items: [{ key: "iron_ore", name: "Iron Ore", quantity: "9", percentage: 100 }],
                    }],
                }],
            };
            if (url === "/api/bot-shop") return { generation: "1", nextRefreshAt: "2030-01-01T00:00:00Z", items: [], resaleItems: [] };
            return { auctions: [], hasMore: false };
        } }));
        const context = createContext({
            document: { querySelector: node, activeElement: null },
            window: { setInterval: vi.fn(), addEventListener: vi.fn() },
            location: { hash: "#mall" }, authReady: Promise.resolve({ user: null }), fetch, encodeURIComponent, BigInt,
        });
        runInContext(readFileSync("public/scripts/store.js", "utf8"), context);
        node("#mallContributionsButton").listeners.click();
        await vi.waitFor(() => expect(node("#mallContributionsStatus").textContent).toBe(""));
        expect(node("#mallContributionsDialog").showModal).toHaveBeenCalledOnce();
        expect(node("#mallContributionsContent").innerHTML).toContain("Tracked contributions");
        expect(node("#mallContributionsContent").innerHTML).toContain("Ada");
        expect(node("#mallContributionsContent").innerHTML).toContain("75% of category");
        expect(node("#mallContributionsContent").innerHTML).toContain("Iron Ore");
        node("#mallContributionsClose").listeners.click();
        expect(node("#mallContributionsDialog").close).toHaveBeenCalledOnce();
    });
});
