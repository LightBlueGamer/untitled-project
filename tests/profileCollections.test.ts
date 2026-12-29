import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

function createPage(fetch: ReturnType<typeof vi.fn>, user: { id: string } | null,
    pinFetch: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ recipes: [], protectItems: false }) }),
    page: "profile" | "leaderboard" = "profile", search = "", initialize = false,
    sessionStorage: Pick<Storage, "getItem" | "setItem"> = {
        getItem: () => null, setItem: () => {},
    },
    protectionFetch: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue({
        ok: true, json: async () => ({ items: [], categories: [], rarities: [], catalog: [], availableCategories: [], availableRarities: [] }),
    })) {
    const nodes = new Map<string, {
        innerHTML: string; textContent: string; href: string; value: string; checked: boolean; disabled: boolean;
        src: string; contentWindow: object; style: { width: string; height: string }; setAttribute: ReturnType<typeof vi.fn>;
        focus: ReturnType<typeof vi.fn>; scrollIntoView: ReturnType<typeof vi.fn>; tabIndex: number;
        classList: { add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn>; toggle: ReturnType<typeof vi.fn>; contains: ReturnType<typeof vi.fn> };
        addEventListener: ReturnType<typeof vi.fn>; querySelector: ReturnType<typeof vi.fn>; querySelectorAll: ReturnType<typeof vi.fn>; replaceChildren: ReturnType<typeof vi.fn>;
    }>();
    const getNode = (selector: string) => {
        if (!nodes.has(selector)) nodes.set(selector, {
            innerHTML: "", textContent: "", href: "", value: "", checked: false, disabled: false,
            src: "", contentWindow: {}, style: { width: "", height: "" }, setAttribute: vi.fn(), focus: vi.fn(), scrollIntoView: vi.fn(), tabIndex: 0,
            classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn(), contains: vi.fn(() => true) },
            addEventListener: vi.fn(), querySelector: vi.fn(() => null), querySelectorAll: vi.fn(() => []),
            replaceChildren: vi.fn(function (this: { innerHTML: string }) { this.innerHTML = ""; }),
        });

        return nodes.get(selector)!;
    };
    const companionSortButtons = ["HP", "DMG", "DEF", "SPD", "CRIT", "POTENTIAL"].map(stat => {
        const button = Object.assign(getNode(`#companionSort-${stat}`), { dataset: { sort: stat } });
        button.querySelector.mockImplementation(() => getNode(`#companionSortArrow-${stat}`));
        return button;
    });
    getNode("#profileCompanionSort").querySelectorAll.mockReturnValue(companionSortButtons);
    const settingsCategories = ["profile", "appearance", "notifications", "artwork", "inventory", "sale-protection"];
    const settingsCategoryButtons = settingsCategories.map(category =>
        Object.assign(getNode(`[data-settings-category="${category}"]`), { dataset: { settingsCategory: category } }));
    const settingsPanels = settingsCategories.map(category =>
        Object.assign(getNode(`[data-settings-panel="${category}"]`), { dataset: { settingsPanel: category } }));
    const pageIds = new Set([...readFileSync(`public/${page}.html`, "utf8").matchAll(/\bid="([^"]+)"/g)].map(match => `#${match[1]}`));
    const context = createContext({
        document: { querySelector: (selector: string) => (selector === "#profileView" && page === "leaderboard") ||
            (initialize && selector.startsWith("#") && selector !== "#current-player-row" && !pageIds.has(selector)) ? null : getNode(selector),
        querySelectorAll: (selector: string) => selector === "[data-settings-category]" ? settingsCategoryButtons
            : selector === "[data-settings-panel]" ? settingsPanels : [], addEventListener: vi.fn() },
        window: { addEventListener: vi.fn(), scrollTo: vi.fn(), innerHeight: 800, setTimeout: vi.fn().mockReturnValue(1), clearTimeout: vi.fn(), sessionStorage },
        location: { search, origin: "https://ledger.example" }, URLSearchParams, encodeURIComponent,
        localStorage: { getItem: () => null, setItem: vi.fn() },
        authReady: Promise.resolve({ user }), setNavCurrent: vi.fn(),
        fetch: (...args: [string, object?]) => args[0] === "/api/items/pins" ? pinFetch(...args)
            : args[0] === "/api/items/sale-protections" ? protectionFetch(...args) : fetch(...args), console,
    });
    const scripts = [...readFileSync(`public/${page}.html`, "utf8").matchAll(/src="\/scripts\/((?:players|leaderboard|profile(?:-(?!card-art)[a-z]+)?)\.js)"/g)]
        .map(match => match[1]);
    for (const name of scripts) {
        const script = readFileSync(`public/scripts/${name}`, "utf8");
        runInContext(initialize ? script : script.replace("void initializePage();", "void initializeAuth().then(() => loadPlayers());"), context);
    }
    return { context, getNode };
}

test("profile artwork previews a selected file and ignores a stale preview", async () => {
    const form = { addEventListener: vi.fn(), querySelector: vi.fn() };
    const first = { size: 10, type: "image/png" };
    const second = { size: 20, type: "image/jpeg" };
    const file = { files: [first], addEventListener: vi.fn() };
    const preview = { src: "", classList: { remove: vi.fn() }, addEventListener: vi.fn() };
    const previewStatus = { textContent: "" };
    const nodes: Record<string, object> = {
        "#profileCardArtForm": form, "#profileCardArtFile": file,
        "#profileCardArtReset": { addEventListener: vi.fn() }, "#profileCardArtStatus": {},
        "#profileCardArtReview": {}, "#profileCardArtPreview": preview, "#profileCardPreviewStatus": previewStatus,
    };
    let resolveFirst!: (response: object) => void;
    const firstResponse = new Promise<object>(resolve => { resolveFirst = resolve; });
    const blob = { name: "latest" };
    const fetch = vi.fn().mockReturnValueOnce(firstResponse).mockResolvedValueOnce({ ok: true, blob: async () => blob });
    const urls = { createObjectURL: vi.fn(() => "blob:latest"), revokeObjectURL: vi.fn() };
    const context = createContext({ document: { querySelector: (selector: string) => nodes[selector] }, fetch, window: {}, URL: urls, AbortController });
    runInContext(readFileSync("public/scripts/profile-card-art.js", "utf8"), context);
    const change = file.addEventListener.mock.calls[0][1] as () => Promise<void>;
    const pending = change();
    file.files = [second];
    await change();
    resolveFirst({ ok: true, blob: async () => ({ name: "stale" }) });
    await pending;
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1][1]).toMatchObject({ method: "POST", body: second, headers: { "Content-Type": "image/jpeg" } });
    expect(urls.createObjectURL).toHaveBeenCalledTimes(1);
    expect(urls.createObjectURL).toHaveBeenCalledWith(blob);
    expect(preview.src).toBe("blob:latest");
    expect(previewStatus.textContent).toContain("Preview only");
});

test("profile artwork accepts files up to 10 MB and rejects larger files before uploading", async () => {
    const button = { disabled: false };
    const form = { addEventListener: vi.fn(), querySelector: vi.fn(() => button) };
    const file = { files: [{ size: 10 * 1024 * 1024, type: "image/jpeg" }], value: "", addEventListener: vi.fn() };
    const reset = { addEventListener: vi.fn(), disabled: false };
    const status = { textContent: "" };
    const nodes: Record<string, object> = {
        "#profileCardArtForm": form, "#profileCardArtFile": file, "#profileCardArtReset": reset,
        "#profileCardArtStatus": status, "#profileCardArtReview": {}, "#profileCardArtPreview": { addEventListener: vi.fn() },
        "#profileCardPreviewStatus": { textContent: "" },
    };
    const fetch = vi.fn().mockResolvedValue({ status: 413 });
    const context = createContext({ document: { querySelector: (selector: string) => nodes[selector] }, fetch, window: {} });
    runInContext(readFileSync("public/scripts/profile-card-art.js", "utf8"), context);
    const submit = form.addEventListener.mock.calls[0][1] as (event: { preventDefault: () => void }) => Promise<void>;
    await submit({ preventDefault() {} });
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][1].headers["Content-Type"]).toBe("image/jpeg");
    expect(status.textContent).toContain("10 MB");
    file.files[0].size++;
    await submit({ preventDefault() {} });
    expect(fetch).toHaveBeenCalledOnce();
    expect(status.textContent).toContain("10 MB");
});

const response = (data: object, ok = true, status = 200) => ({
    ok, status, json: async () => "nextScavengeAt" in data && !("serverTime" in data) ? { ...data, serverTime: Date.now() } : data,
});

test("loads profile inventory and companions concurrently", async () => {
    let finishCompanions!: (value: ReturnType<typeof response>) => void;
    let finishItems!: (value: ReturnType<typeof response>) => void;
    const companions = new Promise<ReturnType<typeof response>>(resolve => { finishCompanions = resolve; });
    const items = new Promise<ReturnType<typeof response>>(resolve => { finishItems = resolve; });
    const fetch = vi.fn((url: string) => {
        if (url === "/api/players?view=leaderboard") return Promise.resolve(response([]));
        if (url === "/api/players/me") return Promise.resolve(response({ id: "me", name: "Player" }));
        if (url === "/api/companions/player/me") return companions;
        if (url === "/api/items/player/me") return items;
        throw new Error(`Unexpected request: ${url}`);
    });
    const { context } = createPage(fetch, null);
    const loading = runInContext('loadProfile("me")', context) as Promise<void>;
    await vi.waitFor(() => {
        expect(fetch).toHaveBeenCalledWith("/api/companions/player/me", expect.any(Object));
        expect(fetch).toHaveBeenCalledWith("/api/items/player/me", expect.any(Object));
    });
    finishCompanions(response({ companions: [] }));
    finishItems(response({
        items: [], backpack: { name: "Pouch", used: 0, capacity: 10 },
        lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
    }));
    await loading;
});

function saleSelection(item: string, quantity: string, maximum: string, price: number, selected = true) {
    let pressed = selected;
    const form = { dataset: { item, price: String(price), tool: item === "iron_pick" ? "true" : "false" },
        elements: { quantity: { value: quantity, max: maximum } } };
    const card = { querySelector: vi.fn(() => form), classList: { toggle: vi.fn() } };
    const button = {
        getAttribute: vi.fn(() => String(pressed)),
        setAttribute: vi.fn((_name: string, value: string) => { pressed = value === "true"; }),
        closest: vi.fn(() => card),
    };
    return { form, card, button };
}

describe("profile collections", () => {
    test("uses profile and team thumbnails with a one-time original-image fallback", async () => {
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/teams/other") return response({ members: [{
                key: "mossprout", name: "Mossprout", slot: 1, imageUrl: "/original-team",
                thumbnailUrl: "/thumbnail-team",
            }], capacity: 5 });
            if (url === "/api/players?view=leaderboard") return response([]);
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, null);
        runInContext(`profileId = "other";
            profileCompanions = [{ key: "mossprout", name: "Mossprout", quantity: 1,
                imageUrl: "/original-group", thumbnailUrl: "/thumbnail-group" }];
            renderProfileCompanions()`, context);
        expect(getNode("#profileCompanions").innerHTML).toContain('src="/thumbnail-group" data-companion-original="/original-group"');
        runInContext(`profileCompanionGroup = "mossprout";
            profileCompanionInstances = [{ id: "1", key: "mossprout", name: "Mossprout",
                imageUrl: "/original-copy", thumbnailUrl: "/thumbnail-copy", gender: "M", potential: {} }];
            renderProfileCompanions()`, context);
        expect(getNode("#profileCompanions").innerHTML).toContain('src="/thumbnail-copy" data-companion-original="/original-copy"');
        await runInContext('loadProfileTeam("other")', context);
        expect(getNode("#profileTeamContent").innerHTML).toContain('src="/thumbnail-team" data-companion-original="/original-team"');
        expect(runInContext('companionPortrait("/animated")', context)).toContain('src="/animated"');
        expect(runInContext('companionPortrait("/animated")', context)).not.toContain("data-companion-original");

        const handlers = getNode("#profileCompanions").addEventListener.mock.calls;
        const errorHandler = handlers.find(([type]: [string]) => type === "error");
        expect(errorHandler?.[2]).toBe(true);
        const image = {
            src: "/thumbnail-copy",
            dataset: { companionOriginal: "/original-copy" },
            matches: () => Boolean(image.dataset.companionOriginal),
        };
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            errorHandler![1]({ target: image });
            expect(image.src).toBe("/original-copy");
            errorHandler![1]({ target: image });
            expect(log).toHaveBeenCalledOnce();
        } finally {
            log.mockRestore();
        }
    });

    test("notification settings load and failed saves restore the previous choice", async () => {
        const fetch = vi.fn(async (url: string) => url === "/api/notifications/preferences"
            ? response({ preferences: Object.fromEntries([
                "shop_restock", "auction_bid", "auction_host_end", "auction_participant_end", "auction_outbid",
                "auction_reminder_5", "auction_reminder_15", "auction_reminder_60", "scavenge_ready",
                "building_complete", "farm_ready", "bank_income", "egg_hatched", "recipe_ready", "weekly_recap",
            ].map(type => [type, "off"])) })
            : response({ players: [] }));
        const page = createPage(fetch, { id: "owner" });
        const select = { value: "", disabled: false, dataset: { notificationType: "bank_income", saved: "" } };
        page.getNode("#notificationPreferences").querySelectorAll.mockReturnValue([select]);
        const save = vi.fn().mockRejectedValue(new Error("Network error"));
        page.context.window.notificationCenter = { request: save };
        page.context.window.deviceNotifications = { enable: vi.fn().mockResolvedValue(undefined) };
        runInContext("profileId = 'owner'", page.context);
        await runInContext("loadNotificationSettings('owner')", page.context);
        expect(page.getNode("#notificationPreferenceFields").innerHTML).toContain("Pinned recipe ingredients collected");
        expect(page.getNode("#notificationPreferenceFields").innerHTML).toContain("Inbox and device");
        expect(select.value).toBe("off");
        select.value = "push";
        const change = page.getNode("#notificationPreferenceFields").addEventListener.mock.calls[0][1] as
            (event: object) => Promise<void>;
        await change({ target: { closest: () => select } });
        expect(save).toHaveBeenCalledWith("/preferences", { type: "bank_income", mode: "push" });
        expect(select.value).toBe("off");
        expect(page.getNode("#notificationPreferenceStatus").textContent).toContain("Network error");
        expect(select.disabled).toBe(false);
    });

    test("choosing a device alert starts subscription immediately and saves even when permission fails", async () => {
        const page = createPage(vi.fn().mockResolvedValue(response({ players: [] })), { id: "owner" });
        const enable = vi.fn().mockRejectedValue(new Error("Permission denied"));
        const save = vi.fn().mockResolvedValue({});
        page.context.window.deviceNotifications = { enable };
        page.context.window.notificationCenter = { request: save };
        const select = { value: "push", disabled: false, dataset: { notificationType: "bank_income", saved: "inbox" } };
        const change = page.getNode("#notificationPreferenceFields").addEventListener.mock.calls[0][1] as
            (event: object) => Promise<void>;
        const pending = change({ target: { closest: () => select } });
        expect(enable).toHaveBeenCalledOnce();
        await pending;
        expect(save).toHaveBeenCalledWith("/preferences", { type: "bank_income", mode: "push" });
        expect(select.dataset.saved).toBe("push");
        expect(page.getNode("#notificationPreferenceStatus").textContent).toContain("this browser is not enabled");
        select.value = "inbox";
        await change({ target: { closest: () => select } });
        expect(enable).toHaveBeenCalledOnce();
    });

    test("scavenges only on the owner's profile and synchronizes the cooldown", async () => {
        const next = new Date(Date.now() + 120_000).toISOString();
        const fetch = vi.fn(async (_url: string, options?: { method?: string }) => {
            if (options?.method === "POST") return response({
                status: "found", finds: [{ item: { name: "Wild Berries", rarity: "Common", category: "Consumable" },
                    quantity: 2, price: 4, odds: 20, pinnedIngredient: true, autoSale: { status: "sold", proceeds: 8 } },
                    { item: { name: "Iron Ore", rarity: "Uncommon", category: "Material" },
                        quantity: 1, price: 18, odds: 200, pinnedIngredient: false, autoSale: { status: "protected" } }],
                experienceAwarded: 32, levelsGained: 1, skillPointsGained: 1, nextScavengeAt: next,
            });
            return response({ nextScavengeAt: next });
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext("initializeAuth()", context);
        runInContext("profileId = 'other'; selectProfileTab('items')", context);
        expect(getNode("#profileScavenge").classList.toggle).toHaveBeenLastCalledWith("hidden", true);
        expect(fetch.mock.calls.filter(call => call[0] === "/api/items/scavenge")).toHaveLength(0);
        runInContext("profileId = 'me'; selectProfileTab('items')", context);
        await vi.waitFor(() => expect(getNode("#profileScavengeCooldown").textContent).toContain("Ready in"));
        expect(getNode("#profileScavengeButton").disabled).toBe(true);
        expect(getNode("#profileScavengeCooldown").textContent).toContain("Shared with /scavenge");
        await runInContext("scavengeFromProfile()", context);
        expect(fetch.mock.calls.filter(call => call[1]?.method === "POST")).toHaveLength(0);

        runInContext("scavengeNextAt = 0; loadProfile = async () => {}", context);
        await runInContext("scavengeFromProfile()", context);
        expect(fetch).toHaveBeenCalledWith("/api/items/scavenge", expect.objectContaining({
            method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
        }));
        expect(getNode("#profileScavengeResult").textContent).toContain("Wild Berries ×2");
        expect(getNode("#profileScavengeResult").textContent).toContain("Auto-sold for $8");
        expect(getNode("#profileScavengeResult").textContent).toContain("Iron Ore ×1");
        expect(getNode("#profileScavengeResult").textContent).toContain("item protected");
        expect(getNode("#profileScavengeResult").textContent).toContain("Gained 1 level");
        expect(getNode("#profileScavengeButton").disabled).toBe(true);
        expect(fetch.mock.calls.filter(call => call[0] === "/api/items/scavenge" && !call[1]?.method)).toHaveLength(1);
    });

    test("handles command cooldowns, full backpacks, and uncertain failures", async () => {
        const next = new Date(Date.now() + 60_000).toISOString();
        const fetch = vi.fn().mockResolvedValue(response([]));
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext("initializeAuth()", context);
        fetch.mockReset()
            .mockResolvedValueOnce(response({ status: "cooldown", nextScavengeAt: next }, false, 409))
            .mockResolvedValueOnce(response({ status: "full", used: 10, capacity: 10 }, false, 409))
            .mockRejectedValueOnce(new Error("offline"));
        runInContext("profileId = 'me'; profileTab = 'items'; scavengeStateKnown = true; scavengeNextAt = 0; loadProfileItems = async () => {}", context);
        await runInContext("scavengeFromProfile()", context);
        expect(getNode("#profileScavengeResult").textContent).toContain("still recovering");
        expect(getNode("#profileScavengeButton").disabled).toBe(true);
        runInContext("scavengeNextAt = 0", context);
        await runInContext("scavengeFromProfile()", context);
        expect(getNode("#profileScavengeResult").textContent).toContain("backpack is full (10/10");
        await runInContext("scavengeFromProfile()", context);
        expect(getNode("#profileScavengeResult").textContent).toContain("could not be confirmed");
    });

    test("ignores an older cooldown response after a scavenging attempt", async () => {
        const fetch = vi.fn().mockResolvedValue(response([]));
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext("initializeAuth()", context);
        const next = new Date(Date.now() + 120_000).toISOString();
        let resolveOld!: (value: object) => void;
        const old = new Promise<object>(resolve => { resolveOld = resolve; });
        fetch.mockReset()
            .mockReturnValueOnce(old)
            .mockResolvedValueOnce(response({
                status: "found", finds: [{ item: { name: "Wild Berries", rarity: "Common", category: "Consumable" },
                    quantity: 1, price: 4, odds: 20, pinnedIngredient: false }],
                experienceAwarded: 20, levelsGained: 0, nextScavengeAt: next,
            }));
        runInContext("profileId = 'me'; profileTab = 'items'; scavengeStateKnown = true; scavengeNextAt = 0; loadProfile = async () => {}", context);
        const pending = runInContext("refreshScavengeCooldown()", context);
        await runInContext("scavengeFromProfile()", context);
        resolveOld(response({ nextScavengeAt: null }));
        await pending;
        expect(getNode("#profileScavengeButton").disabled).toBe(true);
        expect(getNode("#profileScavengeCooldown").textContent).toContain("Ready in");
    });

    test("counts down using server time and rechecks when the timer expires", async () => {
        const fetch = vi.fn().mockResolvedValue(response([]));
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext("initializeAuth()", context);
        let now = Date.now();
        context.Date = { now: () => now, parse: Date.parse };
        const serverStart = now - 60_000;
        fetch.mockReset().mockImplementation(async () => response({
            nextScavengeAt: new Date(serverStart + 2_000).toISOString(),
            serverTime: serverStart + (now - (serverStart + 60_000)),
        }));
        runInContext("profileId = 'me'; selectProfileTab('items')", context);
        await vi.waitFor(() => expect(getNode("#profileScavengeCooldown").textContent).toContain("0m 02s"));
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(getNode("#profileScavengeButton").disabled).toBe(true);

        const timers = context.window.setTimeout as ReturnType<typeof vi.fn>;
        const tick = () => timers.mock.calls.filter(call => call[1] === 1000).at(-1)![0]();
        now += 1_000;
        tick();
        expect(getNode("#profileScavengeCooldown").textContent).toContain("0m 01s");
        expect(getNode("#profileScavengeButton").disabled).toBe(true);
        now += 1_000;
        tick();
        expect(getNode("#profileScavengeButton").disabled).toBe(true);
        await vi.waitFor(() => expect(getNode("#profileScavengeButton").disabled).toBe(false));
        expect(fetch).toHaveBeenCalledTimes(2);

        fetch.mockImplementation(async () => response({ nextScavengeAt: new Date(now + 60_000).toISOString(), serverTime: now }));
        runInContext("selectProfileTab('overview'); selectProfileTab('items')", context);
        await vi.waitFor(() => expect(getNode("#profileScavengeButton").disabled).toBe(true));
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
        const focus = context.window.addEventListener.mock.calls.find((call: unknown[]) => call[0] === "focus")[1];
        focus();
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
    });

    test("refreshes a ready timer when scavenging was used elsewhere", async () => {
        const fetch = vi.fn().mockResolvedValue(response([]));
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext("initializeAuth()", context);
        const now = Date.now();
        fetch.mockReset().mockResolvedValueOnce(response({ nextScavengeAt: null, serverTime: now }))
            .mockResolvedValueOnce(response({ nextScavengeAt: new Date(now + 60_000).toISOString(), serverTime: now }));
        runInContext("profileId = 'me'; selectProfileTab('items')", context);
        await vi.waitFor(() => expect(getNode("#profileScavengeButton").disabled).toBe(false));
        const timers = context.window.setTimeout as ReturnType<typeof vi.fn>;
        timers.mock.calls.filter(call => call[1] === 30_000).at(-1)![0]();
        await vi.waitFor(() => expect(getNode("#profileScavengeCooldown").textContent).toContain("Ready in"));
        expect(getNode("#profileScavengeButton").disabled).toBe(true);
    });

    test("uses server time for a cooldown returned by a scavenging attempt", async () => {
        const fetch = vi.fn().mockResolvedValue(response([]));
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext("initializeAuth()", context);
        const serverTime = Date.now() - 60_000;
        fetch.mockReset().mockResolvedValue(response({
            status: "cooldown", nextScavengeAt: new Date(serverTime + 10_000).toISOString(), serverTime,
        }, false, 409));
        runInContext("profileId = 'me'; profileTab = 'items'; scavengeStateKnown = true; scavengeNextAt = 0", context);
        await runInContext("scavengeFromProfile()", context);
        expect(getNode("#profileScavengeButton").disabled).toBe(true);
        expect(getNode("#profileScavengeCooldown").textContent).toContain("0m 10s");
    });

    test("leaves scavenging disabled on cooldown fetch errors until the user returns", async () => {
        const fetch = vi.fn().mockResolvedValue(response([]));
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext("initializeAuth()", context);
        fetch.mockReset().mockRejectedValueOnce(new Error("offline"))
            .mockResolvedValueOnce(response({ nextScavengeAt: null }));
        runInContext("profileId = 'me'; selectProfileTab('items')", context);
        await vi.waitFor(() => expect(getNode("#profileScavengeCooldown").textContent).toContain("offline"));
        expect(getNode("#profileScavengeButton").disabled).toBe(true);
        expect(fetch).toHaveBeenCalledTimes(1);
        runInContext("selectProfileTab('overview'); selectProfileTab('items')", context);
        await vi.waitFor(() => expect(getNode("#profileScavengeButton").disabled).toBe(false));
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    test("refreshes on return even if a scavenging request is still in flight", async () => {
        const fetch = vi.fn().mockResolvedValue(response([]));
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext("initializeAuth()", context);
        let resolvePost!: (value: object) => void;
        const pendingPost = new Promise<object>(resolve => { resolvePost = resolve; });
        const next = new Date(Date.now() + 60_000).toISOString();
        fetch.mockReset().mockReturnValueOnce(pendingPost).mockResolvedValueOnce(response({ nextScavengeAt: next }));
        runInContext("profileId = 'me'; profileTab = 'items'; scavengeStateKnown = true; scavengeNextAt = 0; loadProfileItems = async () => {}", context);
        const action = runInContext("scavengeFromProfile()", context);
        runInContext("selectProfileTab('overview'); selectProfileTab('items')", context);
        expect(fetch).toHaveBeenCalledTimes(1);
        resolvePost(response({ status: "full", used: 10, capacity: 10 }, false, 409));
        await action;
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
        await vi.waitFor(() => expect(getNode("#profileScavengeCooldown").textContent).toContain("Ready in"));
        expect(getNode("#profileScavengeButton").disabled).toBe(true);
    });

    test("manages item, category and rarity sale protections in settings", async () => {
        const data = {
            items: ["wild_berries"], categories: ["Material"], rarities: ["Rare"],
            availableCategories: ["Material", "Consumable"], availableRarities: ["Common", "Rare"],
            catalog: [
                { key: "wild_berries", name: "Wild Berries", category: "Consumable", rarity: "Common" },
                { key: "iron_ore", name: "Iron Ore", category: "Material", rarity: "Uncommon" },
            ],
        };
        const protectionFetch = vi.fn().mockResolvedValue(response(data));
        const { context, getNode } = createPage(vi.fn().mockResolvedValue(response([])), { id: "me" },
            undefined, "profile", "", false, undefined, protectionFetch);
        await runInContext("initializeAuth()", context);
        runInContext("profileId = 'me'", context);
        await runInContext("loadSaleProtectionSettings('me')", context);
        expect(getNode("#saleProtectionFields").disabled).toBe(false);
        expect(getNode("#saleProtectionCategories").innerHTML).toContain('value="Material" checked');
        expect(getNode("#saleProtectionRarities").innerHTML).toContain('value="Rare" checked');
        expect(getNode("#saleProtectionItems").innerHTML).toContain("Wild Berries");
        protectionFetch.mockResolvedValueOnce(response({ items: ["wild_berries"], categories: ["Material", "Consumable"], rarities: ["Rare"] }));
        const categoryChange = getNode("#saleProtectionCategories").addEventListener.mock.calls.find(call => call[0] === "change")![1];
        categoryChange({ target: { closest: () => ({ dataset: { saleProtection: "category" }, value: "Consumable", checked: true }) } });
        await vi.waitFor(() => expect(protectionFetch).toHaveBeenLastCalledWith("/api/items/sale-protections", expect.objectContaining({
            body: '{"kind":"category","value":"Consumable","enabled":true}',
        })));
        await vi.waitFor(() => expect(getNode("#saleProtectionFields").disabled).toBe(false));
        expect(getNode("#saleProtectionCategories").innerHTML).toContain('value="Consumable" checked');
        getNode("#saleProtectionSearch").value = "iron";
        runInContext("renderSaleProtectionSettings()", context);
        expect(getNode("#saleProtectionItem").innerHTML).toContain("Iron Ore");
        expect(getNode("#saleProtectionItem").innerHTML).not.toContain("Wild Berries");
        protectionFetch.mockResolvedValueOnce(response({ items: ["wild_berries", "iron_ore"], categories: ["Material", "Consumable"], rarities: ["Rare"] }));
        getNode("#saleProtectionItem").value = "iron_ore";
        getNode("#saleProtectionAdd").addEventListener.mock.calls.find(call => call[0] === "click")![1]();
        await vi.waitFor(() => expect(protectionFetch).toHaveBeenLastCalledWith("/api/items/sale-protections", expect.objectContaining({
            method: "PUT", body: '{"kind":"item","value":"iron_ore","enabled":true}',
        })));
        await vi.waitFor(() => expect(getNode("#saleProtectionFields").disabled).toBe(false));
        expect(getNode("#saleProtectionItems").innerHTML).toContain("Iron Ore");
        protectionFetch.mockRejectedValueOnce(new Error("offline"));
        await runInContext("updateSaleProtection('rarity', 'Rare', false)", context);
        expect(getNode("#saleProtectionFields").disabled).toBe(true);
        expect(getNode("#saleProtectionStatus").textContent).toContain("offline");
        runInContext("profileId = 'other'", context);
        const count = protectionFetch.mock.calls.length;
        await runInContext("updateSaleProtection('item', 'iron_ore', false)", context);
        expect(protectionFetch).toHaveBeenCalledTimes(count);
    });

    test("hides sale controls for matching item, category and rarity protections", async () => {
        const inventory = { backpack: { name: "Pouch", used: 4, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 },
            equippedTools: [], toolSlots: 1, items: [
                { key: "wild_berries", name: "Wild Berries", rarity: "Common", category: "Consumable", quantity: 1, price: 4 },
                { key: "iron_ore", name: "Iron Ore", rarity: "Uncommon", category: "Material", quantity: 1, price: 18 },
                { key: "amber_shard", name: "Amber Shard", rarity: "Rare", category: "Component", quantity: 1, price: 55 },
                { key: "glass_shard", name: "Glass Shard", rarity: "Epic", category: "Component", quantity: 1, price: 48 },
            ] };
        const protectionFetch = vi.fn().mockResolvedValue(response({
            items: ["wild_berries"], categories: ["Material"], rarities: ["Rare"],
            catalog: [], availableCategories: [], availableRarities: [],
        }));
        const { context, getNode } = createPage(vi.fn().mockResolvedValue(response(inventory)), { id: "me" },
            undefined, "profile", "", false, undefined, protectionFetch);
        await runInContext("initializeAuth()", context);
        runInContext("profileId = 'me'", context);
        await runInContext("loadProfileItems('me')", context);
        const html = getNode("#profileItems").innerHTML;
        expect(html).not.toContain("Select Wild Berries for sale");
        expect(html).not.toContain("Select Iron Ore for sale");
        expect(html).not.toContain("Select Amber Shard for sale");
        expect(html).toContain("Select Glass Shard for sale");
        expect(html.match(/Protected from sale/g)).toHaveLength(3);
        expect(getNode("#profileItemCategory").innerHTML).toContain("Component");
        expect(getNode("#profileItemRarity").innerHTML).toContain("Epic");
        runInContext("profileItemFilters = { query: '', category: 'Component', rarity: 'Rare' }; renderProfileItems()", context);
        expect(getNode("#profileItems").innerHTML).toContain("Amber Shard");
        expect(getNode("#profileItems").innerHTML).not.toContain("Glass Shard");
        protectionFetch.mockRejectedValueOnce(new Error("offline"));
        await runInContext("loadProfileItems('me')", context);
        expect(getNode("#profileItems").innerHTML).not.toContain("profile-sell-form");
        expect(getNode("#profileSaleStatus").textContent).toContain("Selling is unavailable");
    });

    test("loads and saves auto-sell only for the owner, and shows unlock and error states", async () => {
        const fetch = vi.fn().mockResolvedValue(response([]));
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext("initializeAuth()", context);
        runInContext("profileId = 'me'", context);
        fetch.mockResolvedValueOnce(response({ unlocked: false, enabled: false }));
        await runInContext("loadAutoSellSetting('me')", context);
        expect(getNode("#autoSell").disabled).toBe(true);
        expect(getNode("#autoSellHint").textContent).toContain("Unlock Auto-Sell");
        fetch.mockResolvedValueOnce(response({ unlocked: true, enabled: false }));
        await runInContext("loadAutoSellSetting('me')", context);
        expect(getNode("#autoSell").disabled).toBe(false);
        getNode("#autoSell").checked = true;
        fetch.mockResolvedValueOnce(response({ unlocked: true, enabled: true }));
        await runInContext("saveAutoSellSetting()", context);
        expect(fetch).toHaveBeenLastCalledWith("/api/items/auto-sell", expect.objectContaining({ method: "PUT", body: '{"enabled":true}' }));
        expect(getNode("#autoSell").checked).toBe(true);
        expect(getNode("#autoSellStatus").textContent).toBe("Setting saved.");
        getNode("#autoSell").checked = false;
        fetch.mockResolvedValueOnce(response({ error: "Unavailable" }, false, 503));
        await runInContext("saveAutoSellSetting()", context);
        expect(getNode("#autoSell").disabled).toBe(true);
        expect(getNode("#autoSellStatus").textContent).toContain("Unavailable");
        runInContext("profileId = 'other'", context);
        const count = fetch.mock.calls.length;
        await runInContext("saveAutoSellSetting()", context);
        expect(fetch).toHaveBeenCalledTimes(count);
    });

    test("ignores an auto-sell response for a profile that is no longer open", async () => {
        let finish: (value: ReturnType<typeof response>) => void = () => {};
        const fetch = vi.fn().mockResolvedValue(response([]));
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext("initializeAuth()", context);
        runInContext("profileId = 'me'", context);
        fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const pending = runInContext("loadAutoSellSetting('me')", context);
        runInContext("profileId = 'other'", context);
        finish(response({ unlocked: true, enabled: true }));
        await pending;
        expect(getNode("#autoSell").checked).toBe(false);
        expect(getNode("#autoSell").disabled).toBe(true);
    });

    test("leaderboard pagination offers bounded page links, arrows, and a validated jump", () => {
        const { context, getNode } = createPage(vi.fn().mockResolvedValue(response([])), null, undefined, "leaderboard");
        const pageButton = { dataset: { page: "4" }, addEventListener: vi.fn() };
        getNode("#pagination").querySelectorAll.mockReturnValue([pageButton]);
        const input = Object.assign(getNode("#pageJumpInput"), { reportValidity: vi.fn(() => true) });
        runInContext("renderPlayers = () => {}; currentPage = 1; renderPagination(10, 100)", context);
        const html = getNode("#pagination").innerHTML;
        expect(html).toContain('aria-label="Page 1" aria-current="page"');
        expect(html).toContain('data-page="4"');
        expect(html).toContain('data-page="10"');
        expect(html).toContain("pagination-ellipsis");
        expect(html).toMatch(/id="previousPage"\s+aria-label="Previous page" disabled/);
        expect(html).toContain("Showing 1–10 of 100");

        pageButton.addEventListener.mock.calls[0][1]();
        expect(runInContext("currentPage", context)).toBe(4);
        getNode("#nextPage").addEventListener.mock.calls[0][1]();
        expect(runInContext("currentPage", context)).toBe(5);

        const submit = getNode("#pageJumpForm").addEventListener.mock.calls[0][1];
        input.value = "10";
        submit({ preventDefault: vi.fn() });
        expect(runInContext("currentPage", context)).toBe(10);
        input.reportValidity.mockReturnValue(false);
        input.value = "11";
        submit({ preventDefault: vi.fn() });
        expect(runInContext("currentPage", context)).toBe(10);

        runInContext("renderPagination(10, 100)", context);
        const lastPageHtml = getNode("#pagination").innerHTML;
        expect(lastPageHtml).toContain('aria-label="Page 10" aria-current="page"');
        expect(lastPageHtml).toMatch(/id="nextPage"\s+aria-label="Next page" disabled/);
        runInContext("renderPagination(1, 10)", context);
        expect(getNode("#pagination").innerHTML).toBe("");
    });

    test("new companions and base hatchlings remain highlighted while viewed and clear only on leaving", async () => {
        const copies = [
            { id: "1", key: "mossprout", name: "Mossprout", gender: "M", stats: {}, potential: {}, equipped: true, isNew: false },
            { id: "2", key: "mossprout", name: "Mossprout", gender: "F", stats: {}, potential: {}, inBase: true, isNew: true },
            { id: "3", key: "coinling", name: "Coinling", gender: "M", stats: {}, potential: {}, isNew: true },
        ];
        const fetch = vi.fn(async (url: string, options?: { body?: string }) => {
            if (url.endsWith("/instances")) return response({ companions: copies });
            if (url === "/api/companions/seen") return response({ seenIds: JSON.parse(options!.body!).ids });
            return response([]);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext("initializeAuth()", context);
        runInContext(`profileId = 'me'; profileCompanions = [
            { key: 'mossprout', name: 'Mossprout', quantity: 2, baseQuantity: 1, newCount: 1 },
            { key: 'coinling', name: 'Coinling', quantity: 1, newCount: 1 }
        ]; updateCompanionNewBadge(); selectProfileTab('companions')`, context);
        expect(getNode("#profileCompanionNewBadge").textContent).toBe("");
        expect(getNode("#profileTab-companions").setAttribute).toHaveBeenCalledWith("title", "2 new companions");
        expect(getNode("#profileCompanions").innerHTML).toContain("companion-new");
        await runInContext("profileCompanionGroup = 'mossprout'; loadProfileCompanionInstances(profileId, companionRequest)", context);
        const html = getNode("#profileCompanions").innerHTML;
        expect(html.indexOf("Mossprout #2")).toBeLessThan(html.indexOf("Mossprout #1"));
        expect(html).toContain('companion-new-badge">New');
        expect(html).toContain('companion-base-badge">In base');
        expect(html).toContain("Open base to withdraw");
        expect(html).not.toContain('data-base-companion="2"');
        expect(fetch.mock.calls.filter(([url]) => url === "/api/companions/seen")).toHaveLength(0);
        runInContext("selectProfileTab('overview')", context);
        await vi.waitFor(() => expect(getNode("#profileTab-companions").setAttribute).toHaveBeenCalledWith("title", "1 new companion"));
        expect(fetch).toHaveBeenCalledWith("/api/companions/seen", expect.objectContaining({ body: '{"ids":["2"]}' }));
        expect(runInContext("profileCompanionInstances.find(copy => copy.id === '3').isNew", context)).toBe(true);
        runInContext("selectProfileTab('companions')", context);
        expect(getNode("#profileCompanions").innerHTML).not.toContain('companion-new-badge">New');
    });

    test("live notifications detect a newly hatched base-only group and ignore hidden or stale profile responses", async () => {
        let finish: (value: ReturnType<typeof response>) => void = () => {};
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/companions/notifications") return response({ groups: [{ key: "mossprout", quantity: 1, baseQuantity: 1, newCount: 1 }] });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [{ key: "mossprout", name: "Mossprout", quantity: 1, baseQuantity: 1, newCount: 1 }] });
            return response([]);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext("initializeAuth()", context);
        runInContext("profileId = 'me'; profileCompanions = []", context);
        await runInContext("refreshCompanionNotifications()", context);
        expect(getNode("#profileCompanionNewBadge").textContent).toBe("");
        expect(getNode("#profileTab-companions").setAttribute).toHaveBeenCalledWith("aria-label", "Companions, 1 new");
        expect(getNode("#profileCompanions").innerHTML).toContain("1 in base");
        runInContext("document.hidden = true", context);
        const count = fetch.mock.calls.length;
        await runInContext("refreshCompanionNotifications()", context);
        expect(fetch).toHaveBeenCalledTimes(count);
        runInContext("document.hidden = false", context);
        fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const pending = runInContext("refreshCompanionNotifications()", context);
        runInContext("profileId = 'other'; profileCompanions = []", context);
        finish(response({ groups: [{ key: "coinling", quantity: 1, newCount: 1 }] }));
        await pending;
        expect(runInContext("profileCompanions.length", context)).toBe(0);
    });

    test("failed acknowledgements preserve markers, and visitors cannot acknowledge other collections", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            const fetch = vi.fn().mockResolvedValue(response({ error: "Unavailable" }, false, 503));
            const { context, getNode } = createPage(fetch, { id: "me" });
            await runInContext("initializeAuth()", context);
            runInContext("profileId = 'me'; profileCompanions = [{key:'mossprout',newCount:1}]; viewedNewCompanions.set('42','mossprout')", context);
            await runInContext("acknowledgeViewedCompanions()", context);
            expect(getNode("#profileCompanionNewStatus").textContent).toContain("Unavailable");
            expect(runInContext("profileCompanions[0].newCount", context)).toBe(1);
            expect(runInContext("viewedNewCompanions.size", context)).toBe(1);
            runInContext("profileId = 'other'", context);
            const count = fetch.mock.calls.length;
            await runInContext("acknowledgeViewedCompanions()", context);
            expect(fetch).toHaveBeenCalledTimes(count);
        } finally {
            error.mockRestore();
        }
    });

    test("base-only companions are not offered for adding to a team", async () => {
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/teams/me") return response({ members: [], capacity: 5 });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [
                { key: "mossprout", name: "Mossprout", quantity: 1, baseQuantity: 1 },
                { key: "coinling", name: "Coinling", quantity: 2, baseQuantity: 1 },
            ] });
            return response([]);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext("initializeAuth()", context);
        runInContext("profileId = 'me'", context);
        await runInContext("loadProfileTeam('me')", context);
        expect(getNode("#profileTeamContent").innerHTML).not.toContain('value="mossprout"');
        expect(getNode("#profileTeamContent").innerHTML).toContain('Coinling (1 available)');
    });

    test("tab keyboard order matches the visible progression and inventory grouping", async () => {
        const html = readFileSync("public/profile.html", "utf8");
        const tabBar = html.slice(html.indexOf('<div class="profile-tabs"'), html.indexOf('</div>\n        </nav>'));
        const order = [...tabBar.matchAll(/id="profileTab-([^"]+)"/g)].map(match => match[1]);
        expect(order).toEqual(["overview", "companions", "progression", "inventory", "base", "settings"]);
        const { context, getNode } = createPage(vi.fn().mockResolvedValue(response([])), { id: "me" });
        await runInContext("initializeAuth()", context);
        runInContext('profileId = "me"; profileTab = "companions"', context);
        expect(runInContext("profilePrimaryTabs.join(',')", context)).toBe(order.join(","));
        const keydown = getNode("#profileTab-companions").addEventListener.mock.calls.find(([type]: [string]) => type === "keydown")![1];
        keydown({ key: "ArrowRight", preventDefault: vi.fn() });
        expect(getNode("#profileTab-progression").focus).toHaveBeenCalledOnce();
    });

    test("Base tab is accessible on profiles, supports keyboard navigation, and survives reloads", async () => {
        const html = readFileSync("public/profile.html", "utf8");
        expect(html).toContain('id="profileTab-base" type="button" role="tab" aria-controls="profilePanel-base"');
        expect(html).toContain('id="profilePanel-base" class="profile-panel panel hidden" role="tabpanel" aria-labelledby="profileTab-base"');
        expect(html).toContain('id="baseDeposit"');
        expect(html).toContain('id="baseWithdraw"');
        const values = new Map<string, string>();
        const storage = {
            getItem: vi.fn((key: string) => values.get(key) ?? null),
            setItem: (key: string, value: string) => { values.set(key, value); },
        };
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: url.split("/").at(-1), name: "Player" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });

            test("settings categories show one focused section and preserve their controls", async () => {
                const { context, getNode } = createPage(vi.fn().mockResolvedValue(response([])), { id: "me" });
                await runInContext("initializeAuth()", context);
                runInContext("profileId = 'me'; renderSettingsCategory('artwork')", context);
                expect(getNode('[data-settings-category="artwork"]').setAttribute)
                    .toHaveBeenLastCalledWith("aria-selected", "true");
                expect(getNode('[data-settings-panel="artwork"]').classList.toggle)
                    .toHaveBeenLastCalledWith("hidden", false);
                expect(getNode('[data-settings-panel="profile"]').classList.toggle)
                    .toHaveBeenLastCalledWith("hidden", true);
                expect(getNode("#profileCardArtFile").addEventListener).toHaveBeenCalled();
                expect(getNode("#saleProtectionFields").disabled).toBe(false);
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const first = createPage(fetch, { id: "me" }, undefined, "profile", "?id=other", true, storage);
        await vi.waitFor(() => expect(storage.getItem).toHaveBeenCalledWith("profile-tab:other"));
        first.getNode("#profileTab-base").addEventListener.mock.calls.find(([type]: [string]) => type === "click")![1]();
        expect(first.getNode("#profilePanel-base").classList.toggle).toHaveBeenLastCalledWith("hidden", false);
        expect(values.get("profile-tab:other")).toBe("base");
        const reload = createPage(fetch, { id: "me" }, undefined, "profile", "?id=other", true, storage);
        await vi.waitFor(() => expect(reload.getNode("#profileTab-base").setAttribute)
            .toHaveBeenLastCalledWith("aria-selected", "true"));
        const keydown = reload.getNode("#profileTab-base").addEventListener.mock.calls.find(([type]: [string]) => type === "keydown")![1];
        keydown({ key: "ArrowLeft", preventDefault: vi.fn() });
        expect(reload.getNode("#profileTab-inventory").focus).toHaveBeenCalledOnce();
        expect(values.get("profile-tab:other")).toBe("items");
    });

    test("loads base storage only when its owner opens the profile tab", async () => {
        const owner = createPage(vi.fn().mockResolvedValue(response([])), { id: "me" });
        await runInContext("initializeAuth()", owner.context);
        runInContext("window.loadProfileBase = () => { window.baseLoads = (window.baseLoads || 0) + 1 }; profileId = 'me'; selectProfileTab('base')", owner.context);
        expect(runInContext("window.baseLoads", owner.context)).toBe(1);

        const visitor = createPage(vi.fn().mockResolvedValue(response([])), { id: "visitor" });
        await runInContext("initializeAuth()", visitor.context);
        runInContext("window.loadProfileBase = () => { window.baseLoads = (window.baseLoads || 0) + 1 }; profileId = 'me'; selectProfileTab('base')", visitor.context);
        expect(runInContext("window.baseLoads", visitor.context)).toBeUndefined();
    });

    test("remembers a clicked or keyboard-selected section across reloads, separately for each profile", async () => {
        const values = new Map<string, string>();
        const storage = {
            getItem: vi.fn((key: string) => values.get(key) ?? null),
            setItem: (key: string, value: string) => { values.set(key, value); },
        };
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: url.split("/").at(-1), name: "Player" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            if (url.startsWith("/api/teams/")) return response({ members: [], capacity: 5 });
            throw new Error(`Unexpected request: ${url}`);
        });
        const first = createPage(fetch, { id: "me" }, undefined, "profile", "", true, storage);
        await vi.waitFor(() => expect(storage.getItem).toHaveBeenCalledWith("profile-tab:me"));
        first.getNode("#profileTab-companions").addEventListener.mock.calls.find(([type]: [string]) => type === "click")![1]();
        expect(values.get("profile-tab:me")).toBe("companions");
        const reload = createPage(fetch, { id: "me" }, undefined, "profile", "", true, storage);
        await vi.waitFor(() => expect(reload.getNode("#profileTab-companions").setAttribute)
            .toHaveBeenLastCalledWith("aria-selected", "true"));
        expect(reload.getNode("#profilePanel-companions").classList.toggle).toHaveBeenLastCalledWith("hidden", false);
        reload.getNode("#profileSubtab-team").addEventListener.mock.calls.find(([type]: [string]) => type === "click")![1]();
        expect(values.get("profile-tab:me")).toBe("team");
        const teamReload = createPage(fetch, { id: "me" }, undefined, "profile", "", true, storage);
        await vi.waitFor(() => expect(teamReload.getNode("#profileTab-team").setAttribute)
            .toHaveBeenLastCalledWith("aria-selected", "true"));
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/teams/me", { cache: "no-store" }));
        const other = createPage(fetch, { id: "me" }, undefined, "profile", "?id=other", true, storage);
        await vi.waitFor(() => expect(storage.getItem).toHaveBeenCalledWith("profile-tab:other"));
        expect(other.getNode("#profileTab-overview").setAttribute).toHaveBeenLastCalledWith("aria-selected", "true");
        expect(values.get("profile-tab:me")).toBe("team");
    });

    test.each(["settings", "unknown-tab"])("ignores inaccessible or invalid saved tabs on another profile: %s", async saved => {
        const storage = { getItem: vi.fn(() => saved), setItem: vi.fn() };
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url === "/api/players/other") return response({ id: "other", name: "Other" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { getNode } = createPage(fetch, { id: "me" }, undefined, "profile", "?id=other", true, storage);
        await vi.waitFor(() => expect(storage.getItem).toHaveBeenCalledWith("profile-tab:other"));
        expect(getNode("#profileTab-overview").setAttribute).toHaveBeenLastCalledWith("aria-selected", "true");
        expect(getNode("#profileTab-settings").setAttribute).not.toHaveBeenCalledWith("aria-selected", "true");
        expect(storage.setItem).not.toHaveBeenCalled();
    });

    test.each(["settings", "skills"])("restores the owner's %s section and initializes its content", async saved => {
        const storage = { getItem: () => saved, setItem: vi.fn() };
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url === "/api/players/me") return response({ id: "me", name: "Player" });
            if (url === "/api/players/me/settings") return response({ detailedOverview: true });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { getNode } = createPage(fetch, { id: "me" }, undefined, "profile", "", true, storage);
        await vi.waitFor(() => expect(getNode(`#profileTab-${saved}`).setAttribute).toHaveBeenLastCalledWith("aria-selected", "true"));
        if (saved === "skills") expect(getNode("#profileSkillFrame").src).toBe("/skills?embed=1");
        else await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/players/me/settings", { cache: "no-store" }));
    });

    test("reports unavailable session storage without breaking profile navigation", async () => {
        const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
        try {
            const storage = {
                getItem: () => { throw new Error("storage blocked"); },
                setItem: () => { throw new Error("storage blocked"); },
            };
            const fetch = vi.fn(async (url: string) => {
                if (url === "/api/players?view=leaderboard") return response([]);
                if (url === "/api/players/me") return response({ id: "me", name: "Player" });
                if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
                if (url.startsWith("/api/items/player/")) return response({
                    items: [], backpack: { name: "Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
                });
                throw new Error(`Unexpected request: ${url}`);
            });
            const { getNode } = createPage(fetch, { id: "me" }, undefined, "profile", "", true, storage);
            await vi.waitFor(() => expect(warning).toHaveBeenCalledWith("Could not restore the profile tab:", expect.any(Error)));
            getNode("#profileTab-companions").addEventListener.mock.calls.find(([type]: [string]) => type === "click")![1]();
            expect(warning).toHaveBeenCalledWith("Could not remember the profile tab:", expect.any(Error));
            expect(getNode("#profileTab-companions").setAttribute).toHaveBeenLastCalledWith("aria-selected", "true");
        } finally {
            warning.mockRestore();
        }
    });

    test.each([
        ["own profile", { id: "me" }, "", "me"],
        ["other player's profile", { id: "me" }, "?id=other", "other"],
        ["public profile", null, "?id=other", "other"],
    ])("initializes %s on its own page", async (_label, user, search, expectedId) => {
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([{ id: expectedId, name: "Player" }]);
            if (url === `/api/players/${expectedId}`) return response({ id: expectedId, name: "Player" });
            if (url === `/api/companions/player/${expectedId}`) return response({ companions: [] });
            if (url === `/api/items/player/${expectedId}`) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { getNode } = createPage(fetch, user, undefined, "profile", search, true);
        await vi.waitFor(() => expect(getNode("#profileName").textContent).toBe("Player"));
        expect(getNode("#profileContent").classList.remove).toHaveBeenCalledWith("hidden");
        expect(getNode("#jumpToPlayer").classList.toggle).toHaveBeenCalledWith("hidden", user?.id !== expectedId);
        expect(getNode("#profileRank").textContent).toBe("Leaderboard rank #1");
    });

    test("guest without an ID sees a sign-in prompt rather than a placeholder profile", async () => {
        const fetch = vi.fn(async (_url: string) => response([]));
        const { getNode } = createPage(fetch, null, undefined, "profile", "", true);
        await vi.waitFor(() => expect(getNode("#profilePageStatus").textContent).toContain("Sign in"));
        expect(getNode("#profileContent").classList.remove).not.toHaveBeenCalledWith("hidden");
        expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/players?view=leaderboard"]);
    });

    test("leaderboard initializes without profile DOM and links to the separate profile", async () => {
        const fetch = vi.fn(async () => response([{ id: "other", name: "Other", prestige: 1 }]));
        const { getNode } = createPage(fetch, null, undefined, "leaderboard", "", true);
        await vi.waitFor(() => expect(getNode("#playersBody").innerHTML).toContain('href="/profile?id=other"'));
    });

    test("find me on the leaderboard retains the load error if the leaderboard is unavailable", async () => {
        const fetch = vi.fn(async () => response({}, false, 503));
        const { getNode } = createPage(fetch, { id: "me" }, undefined, "leaderboard", "?find=me", true);
        await vi.waitFor(() => expect(getNode("#error").textContent).toContain("Could not load the ledger"));
        expect(getNode("#error").textContent).toContain("503");
    });

    test("find me on the leaderboard scrolls to the signed-in player", async () => {
        const fetch = vi.fn(async () => response([{ id: "me", name: "Player" }]));
        const { getNode } = createPage(fetch, { id: "me" }, undefined, "leaderboard", "?find=me", true);
        await vi.waitFor(() => expect(getNode("#current-player-row").scrollIntoView).toHaveBeenCalledOnce());
        expect(getNode("#playersBody").innerHTML).toContain('id="current-player-row"');
    });

    test("a profile stays accessible when leaderboard rank data is unavailable", async () => {
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response({}, false, 503);
            if (url === "/api/players/other") return response({ id: "other", name: "Player" });
            if (url === "/api/companions/player/other") return response({ companions: [] });
            if (url === "/api/items/player/other") return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { getNode } = createPage(fetch, null, undefined, "profile", "?id=other", true);
        await vi.waitFor(() => expect(getNode("#profileName").textContent).toBe("Player"));
        expect(getNode("#profileRank").textContent).toBe("Leaderboard rank unavailable");
    });

    test("renames and resets individual copies, escapes names, reports refresh errors and hides controls from visitors", async () => {
        let nickname: string | null = null;
        let failRefresh = false;
        const fetch = vi.fn(async (url: string, options?: { body?: string }) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: url.split("/").at(-1), name: "Player" });
            if (url.endsWith("/instances")) return failRefresh ? response({}, false, 500) : response({ companions: [{
                id: "123", key: "mossprout", name: nickname ?? "Mossprout", speciesName: "Mossprout", nickname,
                gender: "M", rarity: "Common", stats: { HP: 59 }, potential: { HP: 31 },
            }] });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [
                { key: "mossprout", name: "Mossprout", rarity: "Common", quantity: 1 },
            ] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            if (url === "/api/companions/instances/123/name") {
                nickname = JSON.parse(options!.body!).name.trim() || null;
                return response({ nickname });
            }
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        await runInContext('profileCompanionGroup = "mossprout"; loadProfileCompanionInstances("me", companionRequest)', context);
        const collection = getNode("#profileCompanions");
        expect(collection.innerHTML).toContain('data-companion-rename="123"');
        expect(collection.innerHTML).toContain('<strong>Stats:</strong> HP 59');
        expect(collection.innerHTML).toMatch(/<details><summary>Potential and equipped bonus<\/summary>\s*<p[^>]*><strong>Potential:<\/strong> HP 31/);
        const submit = collection.addEventListener.mock.calls.find(([type]: [string]) => type === "submit")![1];
        const button = { disabled: false };
        const form = { dataset: { companionRename: "123" }, elements: { nickname: { value: '  "<Sprout>"  ' } }, querySelector: () => button };
        const event = { preventDefault: vi.fn(), target: { closest: () => form } };
        await submit(event);
        expect(event.preventDefault).toHaveBeenCalled();
        expect(fetch).toHaveBeenCalledWith("/api/companions/instances/123/name", expect.objectContaining({
            method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
        }));
        expect(collection.innerHTML).toContain("&lt;Sprout&gt;");
        expect(collection.innerHTML).not.toContain("<Sprout>");
        expect(getNode("#profileCompanionRenameStatus").textContent).toBe("Companion name saved.");
        expect(button.disabled).toBe(false);
        form.elements.nickname.value = "";
        await submit(event);
        expect(collection.innerHTML).toContain("Mossprout #123");
        failRefresh = true;
        await submit(event);
        expect(getNode("#profileCompanionRenameStatus").textContent).toContain("Name saved, but the collection could not refresh");
        expect(collection.innerHTML).toContain("Could not load individual companions");
        failRefresh = false;
        await runInContext('loadProfile("other");', context);
        await runInContext('profileCompanionGroup = "mossprout"; loadProfileCompanionInstances("other", companionRequest)', context);
        expect(collection.innerHTML).not.toContain("data-companion-rename");
    });

    test("rename failures remain explicit and stale responses do not update another profile", async () => {
        let rejectRename = true;
        let finish!: (value: ReturnType<typeof response>) => void;
        const pending = new Promise<ReturnType<typeof response>>(resolve => { finish = resolve; });
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: url.split("/").at(-1), name: "Player" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            if (url === "/api/companions/instances/123/name") return rejectRename ? response({ error: "Not your companion." }, false, 404) : pending;
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        const button = { disabled: false };
        context.renameEvent = { preventDefault: vi.fn(), target: { closest: () => ({
            dataset: { companionRename: "123" }, elements: { nickname: { value: "Sprout" } }, querySelector: () => button,
        }) } };
        await runInContext("renameProfileCompanion(renameEvent)", context);
        expect(getNode("#profileCompanionRenameStatus").textContent).toContain("Not your companion.");
        expect(button.disabled).toBe(false);
        rejectRename = false;
        const renaming = runInContext("renameProfileCompanion(renameEvent)", context);
        expect(button.disabled).toBe(true);
        await runInContext('loadProfile("other")', context);
        const before = getNode("#profileCompanions").innerHTML;
        finish(response({ nickname: "Sprout" }));
        await renaming;
        expect(getNode("#profileCompanions").innerHTML).toBe(before);
        expect(getNode("#profileCompanionRenameStatus").textContent).toBe("");
        expect(button.disabled).toBe(false);
    });

    test("individual pages highlight equipped and team copies, retain selection on refresh and return to groups", async () => {
        const copies = Array.from({ length: 14 }, (_, index) => ({
            id: String(index + 1), key: "mossprout", name: "Mossprout", speciesName: "Mossprout", rarity: "Common",
            stats: { HP: 45 + index, DMG: 12, DEF: 18, SPD: 16, CRIT: 3 },
            gender: index % 2 ? "F" : "M", potential: { HP: index + 1, DMG: 2, DEF: 3, SPD: 4, CRIT: 5 },
            equipped: index === 12, teamSlot: index === 13 ? 1 : index === 12 ? 2 : null,
        }));
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: "me", name: "Player" });
            if (url.endsWith("/instances")) return response({ companions: copies });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [
                { key: "mossprout", name: "Mossprout", rarity: "Common", quantity: 14 },
            ] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        const collection = getNode("#profileCompanions");
        const click = collection.addEventListener.mock.calls.find(([type, handler]: [string, (...args: never[]) => void]) =>
            type === "click" && handler.toString().includes("data-companion-group"))![1];
        click({ target: { closest: (selector: string) => selector === 'button[data-companion-group]' ? { dataset: { companionGroup: "mossprout" } } : null } });
        await vi.waitFor(() => expect(collection.innerHTML).toContain("Page 1 of 2"));
        expect(collection.innerHTML).toContain("companion-equipped");
        expect(collection.innerHTML).toContain("companion-on-team");
        expect(collection.innerHTML).toContain("Team slot 1");
        expect(collection.innerHTML).toContain('data-equipment-instance="13"');
        expect(collection.innerHTML).toContain('data-team-instance="14" disabled');
        expect(collection.innerHTML).toContain('companion-equipped-badge');
        expect(collection.innerHTML).toContain('companion-team-badge');
        expect(collection.innerHTML).toMatch(/profile-companion-card-heading">\s*<span[^>]*>Mossprout #13<\/span>\s*<div class="profile-companion-badges">/);
        expect(collection.innerHTML).toContain('<strong>Stats:</strong> HP 57');
        expect(collection.innerHTML).toMatch(/<details><summary>Potential and equipped bonus<\/summary>\s*<p[^>]*><strong>Potential:<\/strong> HP 13/);
        const order = () => [...collection.innerHTML.matchAll(/Mossprout #(\d+)<\/span>/g)].map(match => match[1]);
        expect(order().slice(0, 3)).toEqual(["13", "14", "1"]);
        expect(collection.innerHTML.match(/<li /g)).toHaveLength(12);
        click({ target: { closest: (selector: string) => selector === 'button[data-companion-page]' ? { disabled: false, dataset: { companionPage: "next" } } : null } });
        expect(collection.innerHTML.match(/<li /g)).toHaveLength(2);
        expect(collection.innerHTML).toContain("Mossprout #12");
        expect(collection.innerHTML).not.toContain("companion-equipped-badge");
        await runInContext('loadProfile("me", true)', context);
        expect(collection.innerHTML).toContain("Page 2 of 2");
        getNode("#companionSort-HP").addEventListener.mock.calls.find(([type]: [string]) => type === "click")![1]();
        expect(collection.innerHTML).toContain("Page 1 of 2");
        expect(order().slice(0, 3)).toEqual(["13", "14", "12"]);
        getNode("#companionSort-HP").addEventListener.mock.calls.find(([type]: [string]) => type === "click")![1]();
        expect(order().slice(0, 3)).toEqual(["13", "14", "1"]);
        click({ target: { closest: (selector: string) => selector === 'button[data-companion-back]' ? {} : null } });
        expect(collection.innerHTML).toContain('data-companion-group="mossprout"');
        expect(collection.innerHTML).not.toContain('data-equipment-action');
    });

    test("shows total Potential and sorts individual copies without changing group sorting", async () => {
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: "me", name: "Player" });
            if (url.endsWith("/instances")) return response({ companions: [
                { id: "1", key: "moss", name: "Moss", gender: "M", potential: { HP: 1, DMG: 1, DEF: 1, SPD: 1, CRIT: 1 } },
                { id: "2", key: "moss", name: "Moss", gender: "F", potential: { HP: 31, DMG: 31, DEF: 31, SPD: 31, CRIT: 31 } },
                { id: "3", key: "moss", name: "Moss", gender: "M", potential: { HP: 10 } },
                { id: "4", key: "moss", name: "Moss", gender: "M", isNew: true, potential: { HP: 2, DMG: 2, DEF: 2, SPD: 2, CRIT: 2 } },
                { id: "5", key: "moss", name: "Moss", gender: "F", equipped: true, potential: { HP: 3, DMG: 3, DEF: 3, SPD: 3, CRIT: 3 } },
            ] });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [{ key: "moss", name: "Moss", quantity: 5 }] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        const button = getNode("#companionSort-POTENTIAL");
        expect(button.classList.toggle).toHaveBeenLastCalledWith("hidden", true);
        const collection = getNode("#profileCompanions");
        const click = collection.addEventListener.mock.calls.find(([type, handler]: [string, (...args: never[]) => void]) =>
            type === "click" && handler.toString().includes("data-companion-group"))![1];
        click({ target: { closest: (selector: string) => selector === "button[data-companion-group]" ? { dataset: { companionGroup: "moss" } } : null } });
        await vi.waitFor(() => expect(collection.innerHTML).toContain("Moss #5"));
        expect(button.classList.toggle).toHaveBeenLastCalledWith("hidden", false);
        expect(collection.innerHTML).toContain("<strong>Total Potential:</strong> 155 / 155");
        expect(collection.innerHTML).toContain("<strong>Total Potential:</strong> 5 / 155");
        expect(collection.innerHTML).toContain("<strong>Total Potential:</strong> —");
        const order = () => [...collection.innerHTML.matchAll(/Moss #(\d+)<\/span>/g)].map(match => match[1]);
        const sort = button.addEventListener.mock.calls.find(([type]: [string]) => type === "click")![1];
        sort();
        expect(order()).toEqual(["4", "5", "2", "1", "3"]);
        expect(button.setAttribute).toHaveBeenLastCalledWith("aria-label", "Sort by total Potential, descending");
        sort();
        expect(order()).toEqual(["4", "5", "1", "2", "3"]);
        click({ target: { closest: (selector: string) => selector === "button[data-companion-back]" ? {} : null } });
        expect(button.classList.toggle).toHaveBeenLastCalledWith("hidden", true);
        expect(button.setAttribute).toHaveBeenCalledWith("aria-pressed", "false");
        expect(collection.innerHTML).toContain('data-companion-group="moss"');
    });

    test("sends a specific companion from its card and refreshes the collection", async () => {
        let owned = true;
        let fail = false;
        const copy = { id: "42", key: "scout", name: "Scout", speciesName: "Scout", rarity: "Common",
            gender: "F", stats: {}, potential: {}, equipped: true, teamSlot: 1 };
        const fetch = vi.fn(async (url: string, options?: { body?: string }) => {
            if (url === "/api/base/transfer") {
                if (fail) return response({ error: "Base companion capacity is full." }, false, 409);
                expect(JSON.parse(options!.body!)).toEqual({ direction: "deposit", kind: "companion", key: "42", quantity: 1 });
                owned = false;
                return response({ ok: true });
            }
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: "me", name: "Player" });
            if (url.endsWith("/instances")) return response({ companions: owned ? [copy] : [] });
            if (url.startsWith("/api/companions/player/")) return response({ companions: owned ? [{ key: "scout", name: "Scout", quantity: 1 }] : [] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        runInContext('profileCompanionGroup = "scout"; profileCompanionInstances = [{ id: "42", key: "scout", name: "Scout", speciesName: "Scout", gender: "F", stats: {}, potential: {}, equipped: true, teamSlot: 1 }]; renderProfileCompanions()', context);
        expect(getNode("#profileCompanions").innerHTML).toContain('data-base-companion="42" data-base-assigned="true"');
        const confirm = vi.fn(() => false);
        context.window.confirm = confirm;
        const button = { dataset: { baseCompanion: "42", baseAssigned: "true" }, disabled: false };
        context.baseEvent = { target: { closest: () => button } };
        await runInContext("sendProfileCompanionToBase(baseEvent)", context);
        expect(fetch).not.toHaveBeenCalledWith("/api/base/transfer", expect.anything());
        confirm.mockReturnValue(true);
        fail = true;
        await runInContext("sendProfileCompanionToBase(baseEvent)", context);
        expect(getNode("#profileCompanionBaseStatus").textContent).toContain("capacity is full");
        expect(button.disabled).toBe(false);
        fail = false;
        await runInContext("sendProfileCompanionToBase(baseEvent)", context);
        expect(getNode("#profileCompanionBaseStatus").textContent).toContain("Companion sent");
        expect(getNode("#profileCompanions").innerHTML).not.toContain('data-base-companion="42"');
        runInContext('profileId = "other"; profileCompanionGroup = "scout"; profileCompanions = [{ key: "scout", name: "Scout" }]; profileCompanionInstances = [{ id: "42", key: "scout", name: "Scout", gender: "F", stats: {}, potential: {} }]; renderProfileCompanions()', context);
        expect(getNode("#profileCompanions").innerHTML).not.toContain("data-base-companion");
    });

    test("equipment replacement keeps the selected individual copy in the confirmation request", async () => {
        const fetch = vi.fn(async (url: string, options?: { body?: string }) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: "me", name: "Player" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            if (url === "/api/equipment") {
                const body = JSON.parse(options!.body!);
                return body.replace ? response({ status: "equipped" }) : response({ status: "full", equipped: [{ key: "mossprout", name: "Mossprout" }] }, false, 409);
            }
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        const dataset = { equipmentKind: "companion", equipmentKey: "sparkit", equipmentName: "Sparkit", equipmentAction: "equip", equipmentInstance: "123" };
        context.equipmentEvent = { target: { closest: () => ({ dataset, disabled: false }) } };
        await runInContext("changeProfileEquipment(equipmentEvent)", context);
        expect(getNode("#profileCompanionEquipmentConfirm").innerHTML).toContain('data-equipment-instance="123"');
        context.equipmentEvent = { target: { closest: () => ({ dataset: { ...dataset, equipmentAction: "replace", equipmentReplace: "mossprout" }, disabled: false }) } };
        await runInContext("changeProfileEquipment(equipmentEvent)", context);
        expect(JSON.parse(fetch.mock.calls.filter(([url]) => url === "/api/equipment").at(-1)![1]!.body!))
            .toEqual({ kind: "companion", action: "equip", key: "sparkit", instanceId: "123", replace: "mossprout" });
    });

    test("paginates companion cards and resets the page when filtering", async () => {
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: "me", name: "Player" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: Array.from({ length: 14 }, (_, index) => ({
                key: `companion${index}`, name: `Companion ${index}`, rarity: "Common", quantity: 1,
            })) });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        const collection = getNode("#profileCompanions");
        expect(collection.innerHTML).toContain("Page 1 of 2");
        expect(collection.innerHTML).toContain("Companion 11</button>");
        expect(collection.innerHTML).not.toContain("Companion 12</button>");
        const click = collection.addEventListener.mock.calls.find(([type, handler]: [string, (...args: never[]) => void]) =>
            type === "click" && handler.toString().includes("data-companion-page"))![1];
        click({ target: { closest: (selector: string) => selector === 'button[data-companion-page]' ? { disabled: false, dataset: { companionPage: "next" } } : null } });
        expect(collection.innerHTML).toContain("Page 2 of 2");
        expect(collection.innerHTML).toContain("Companion 12</button>");
        expect(collection.innerHTML).not.toContain("Companion 0</button>");
        const search = getNode("#profileCompanionSearch");
        search.value = "Companion 0";
        search.addEventListener.mock.calls.find(([type]: [string]) => type === "input")![1]();
        expect(collection.innerHTML).toContain("Companion 0</button>");
        expect(collection.innerHTML).not.toContain("Page 2");
    });

    test("team tab adds owned copies, removes a slot, and shows other teams read-only", async () => {
        let members = [{ slot: 1, key: "mossprout", name: "Mossprout", rarity: "Common", stats: { HP: 45 } }];
        let rejectAdd = false;
        const fetch = vi.fn(async (url: string, options?: { method?: string; body?: string }) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: url.split("/").at(-1), name: "Player" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [
                { key: "mossprout", name: "Mossprout", rarity: "Common", quantity: 2 },
                { key: "mossprout~gold", name: "Gold Mossprout", rarity: "Common", quantity: 1 },
                { key: "retired", name: null, rarity: null, quantity: 1 },
            ] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            if (url === "/api/teams/me") return response({ members, capacity: 5 });
            if (url === "/api/teams/other") return response({ members: [{ slot: 1, key: "mossprout~gold", name: "Gold Mossprout", rarity: "Common", stats: { HP: 56 } }], capacity: 5 });
            if (url === "/api/teams" && options?.method === "POST") {
                const body = JSON.parse(options.body!);
                if (body.action === "add" && rejectAdd) return response({ error: "No available copies" }, false, 409);
                if (body.action === "add") members.push({ slot: members.length + 1, key: body.key, name: "Mossprout", rarity: "Common", stats: { HP: 45 } });
                else members = members.filter(member => member.slot !== body.slot).map((member, index) => ({ ...member, slot: index + 1 }));
                return response({ status: body.action === "add" ? "added" : "removed" });
            }
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        runInContext('selectProfileTab("team")', context);
        await vi.waitFor(() => expect(getNode("#profileTeamContent").innerHTML).toContain("1/5 companions"));
        expect(getNode("#profileTeamContent").innerHTML).toContain("Mossprout (1 available)");
        expect(getNode("#profileTeamContent").innerHTML).toContain("Gold Mossprout (1 available)");
        expect(getNode("#profileTeamContent").innerHTML).toContain("retired (retired) (1 available)");
        getNode("#profileTeamChoice").value = "mossprout";
        const addButton = { disabled: false, hasAttribute: (name: string) => name === "data-team-add" };
        context.teamEvent = { target: { closest: () => addButton } };
        await runInContext("changeProfileTeam(teamEvent)", context);
        expect(getNode("#profileTeamContent").innerHTML).toContain("2/5 companions");
        expect(getNode("#profileTeamContent").innerHTML).not.toContain('<option value="mossprout">');
        const removeButton = { disabled: false, hasAttribute: () => false, dataset: { teamRemove: "1", teamKey: "mossprout" } };
        context.teamEvent = { target: { closest: () => removeButton } };
        await runInContext("changeProfileTeam(teamEvent)", context);
        expect(getNode("#profileTeamStatus").textContent).toContain("removed");
        expect(getNode("#profileTeamContent").innerHTML).toContain("1/5 companions");
        rejectAdd = true;
        context.teamEvent = { target: { closest: () => addButton } };
        await runInContext("changeProfileTeam(teamEvent)", context);
        expect(getNode("#profileTeamStatus").textContent).toContain("No available copies");
        expect(getNode("#profileTeamContent").innerHTML).toContain("1/5 companions");
        await runInContext('loadProfile("other")', context);
        runInContext('selectProfileTab("team")', context);
        await vi.waitFor(() => expect(getNode("#profileTeamContent").innerHTML).toContain("HP 56"));
        expect(getNode("#profileTeamContent").innerHTML).toContain("Gold Mossprout");
        expect(getNode("#profileTeamContent").innerHTML).not.toContain("data-team-remove");
        expect(getNode("#profileTeamContent").innerHTML).not.toContain("data-team-add");
    });

    test("grouped cards open individual companions and only owners can add specific copies", async () => {
        let error = "";
        const fetch = vi.fn(async (url: string, options?: { method?: string; body?: string }) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: url.split("/").at(-1), name: "Player" });
            if (url.endsWith("/instances")) return response({ companions: [
                { id: "12", key: "mossprout~gold", name: "Gold Mossprout", rarity: "Common", gender: "F", potential: { HP: 8, DMG: 2 }, stats: { HP: 56, DMG: 15 } },
                { id: "13", key: "<old>", name: null, rarity: null, gender: "M", potential: { HP: 1 }, stats: null },
            ] });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [
                { key: "mossprout~gold", name: "Gold Mossprout", rarity: "Common", quantity: 2, stats: { HP: 56, DMG: 15 } },
                { key: "<old>", name: null, rarity: null, quantity: 1, stats: null },
            ] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            if (url === "/api/teams" && options?.method === "POST") {
                return error ? response({ error }, false, 409) : response({ status: "added" });
            }
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        runInContext('selectProfileTab("companions")', context);
        let html = getNode("#profileCompanions").innerHTML;
        expect(html).not.toContain('data-team-companion');
        expect(html).not.toContain('data-equipment-action');
        await runInContext('profileCompanionGroup="mossprout~gold"; loadProfileCompanionInstances(profileId, companionRequest)', context);
        html = getNode("#profileCompanions").innerHTML;
        expect(html).toContain("<strong>Stats:</strong> HP 56 · DMG 15");
        expect(html).toContain("<strong>Potential:</strong> HP 8 · DMG 2");
        expect(html).toContain('Female');
        expect(html).toContain('data-team-companion="mossprout~gold"');
        expect(html).not.toContain('data-team-companion="&lt;old&gt;"');
        const button = {
            disabled: false, dataset: { teamCompanion: "mossprout~gold", teamInstance: "12" },
            hasAttribute: (name: string) => name === "data-team-companion",
        };
        context.teamEvent = { target: { closest: () => button } };
        await runInContext("changeProfileTeam(teamEvent)", context);
        const call = fetch.mock.calls.find(([url]) => url === "/api/teams")!;
        expect(JSON.parse(call[1]!.body!)).toEqual({ action: "add", key: "mossprout~gold", instanceId: "12" });
        expect(getNode("#profileCompanionTeamStatus").textContent).toBe("Companion added to your team.");
        error = "Your team already has five companions.";
        await runInContext("changeProfileTeam(teamEvent)", context);
        expect(getNode("#profileCompanionTeamStatus").textContent).toContain(error);
        error = "You do not own another available copy of that companion.";
        await runInContext("changeProfileTeam(teamEvent)", context);
        expect(getNode("#profileCompanionTeamStatus").textContent).toContain(error);
        await runInContext('loadProfile("other")', context);
        await runInContext('profileCompanionGroup="mossprout~gold"; loadProfileCompanionInstances(profileId, companionRequest)', context);
        html = getNode("#profileCompanions").innerHTML;
        expect(html).toContain("HP 56 · DMG 15");
        expect(html).not.toContain("data-team-companion");
        expect(getNode("#profileCompanionTeamStatus").textContent).toBe("");
        const postCount = fetch.mock.calls.filter(([url]) => url === "/api/teams").length;
        await runInContext("changeProfileTeam(teamEvent)", context);
        expect(fetch.mock.calls.filter(([url]) => url === "/api/teams")).toHaveLength(postCount);
    });

    test("filters and sorts grouped companions without displaying individual controls", async () => {
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: url.split("/").at(-1), name: "Player" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [
                { key: "moss", name: "Moss", rarity: "Common", quantity: 1, stats: { HP: 45, DMG: 4, DEF: 3, SPD: 2, CRIT: 1 } },
                { key: "moss~gold", name: "Gold Moss", rarity: "Common", quantity: 1, stats: { HP: 56, DMG: 5, DEF: 4, SPD: 3, CRIT: 2 } },
                { key: "old", name: null, rarity: null, quantity: 1, stats: null },
            ] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        const search = getNode("#profileCompanionSearch");
        const html = () => getNode("#profileCompanions").innerHTML;
        const event = (node: typeof search, name: string) =>
            node.addEventListener.mock.calls.find(([type]: [string]) => type === name)![1]();
        const order = () => [...html().matchAll(/data-companion-group="([^"]+)"/g)].map(match => match[1]);
        expect(order()).toEqual(["moss", "moss~gold", "old"]);
        for (const stat of ["HP", "DMG", "DEF", "SPD", "CRIT"]) {
            const button = getNode(`#companionSort-${stat}`);
            event(button, "click");
            expect(order()).toEqual(["moss~gold", "moss", "old"]);
            expect(getNode(`#companionSortArrow-${stat}`).textContent).toBe("▼");
            expect(button.setAttribute).toHaveBeenCalledWith("aria-pressed", "true");
            expect(button.setAttribute).toHaveBeenLastCalledWith("aria-label", expect.stringContaining("descending"));
            event(button, "click");
            expect(order()).toEqual(["moss", "moss~gold", "old"]);
            expect(getNode(`#companionSortArrow-${stat}`).textContent).toBe("▲");
            for (const other of ["HP", "DMG", "DEF", "SPD", "CRIT"].filter(key => key !== stat)) {
                expect(getNode(`#companionSortArrow-${other}`).textContent).toBe("↕");
            }
        }
        search.value = "  GOLD moss  ";
        event(search, "input");
        expect(order()).toEqual(["moss~gold"]);
        expect(html()).not.toContain("data-equipment-action");
        search.value = "OLD (RETIRED)";
        event(search, "input");
        expect(order()).toEqual(["old"]);
        search.value = "not found";
        event(search, "input");
        expect(html()).toContain("No companions match your search.");
        search.value = "moss";
        event(search, "input");
        await runInContext('loadProfile("me", true)', context);
        expect(search.value).toBe("moss");
        expect(order()).toEqual(["moss", "moss~gold"]);
        expect(getNode("#companionSortArrow-CRIT").textContent).toBe("▲");
        await runInContext('loadProfile("other")', context);
        expect(search.value).toBe("");
        expect(order()).toEqual(["moss", "moss~gold", "old"]);
        expect(getNode("#companionSortArrow-CRIT").textContent).toBe("↕");
        expect(getNode("#companionSort-CRIT").setAttribute).toHaveBeenCalledWith("aria-pressed", "false");
        expect(html()).toContain("Gold Moss");
        expect(html()).not.toContain("data-team-companion");
        expect(getNode("#profileCompanionSummary").innerHTML).toContain("<span>Species</span><strong>3</strong>");
        runInContext("profileCompanionFilter = 'new'; renderProfileCompanions()", context);
        expect(order()).toEqual([]);
        runInContext("profileCompanionFilter = 'all'; renderProfileCompanions()", context);
    });

    test("companion filters do not replace loading or error messages", async () => {
        let resolveCompanions!: (value: ReturnType<typeof response>) => void;
        const pending = new Promise<ReturnType<typeof response>>(resolve => { resolveCompanions = resolve; });
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: "me", name: "Player" });
            if (url.startsWith("/api/companions/player/")) return pending;
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        const loading = runInContext('loadProfile("me")', context);
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/companions/player/me", { cache: "no-store" }));
        const search = getNode("#profileCompanionSearch");
        search.value = "moss";
        search.addEventListener.mock.calls.find(([type]: [string]) => type === "input")![1]();
        expect(getNode("#profileCompanions").textContent).toBe("Loading companions…");
        resolveCompanions(response({}, false, 503));
        await loading;
        search.addEventListener.mock.calls.find(([type]: [string]) => type === "input")![1]();
        expect(getNode("#profileCompanions").textContent).toContain("Could not load companions.");
    });

    test("a stale companion response cannot replace a newer filtered collection", async () => {
        let resolveOld!: (value: ReturnType<typeof response>) => void;
        const old = new Promise<ReturnType<typeof response>>(resolve => { resolveOld = resolve; });
        let companionLoads = 0;
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: "me", name: "Player" });
            if (url.startsWith("/api/companions/player/")) {
                if (++companionLoads === 1) return old;
                return response({ companions: [{ key: "new", name: "New", quantity: 1 }] });
            }
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        const firstLoad = runInContext('loadProfile("me")', context);
        await vi.waitFor(() => expect(companionLoads).toBe(1));
        await runInContext('loadProfile("me", true)', context);
        resolveOld(response({ companions: [{ key: "old", name: "Old", quantity: 1 }] }));
        await firstLoad;
        const search = getNode("#profileCompanionSearch");
        search.value = "new";
        search.addEventListener.mock.calls.find(([type]: [string]) => type === "input")![1]();
        expect(getNode("#profileCompanions").innerHTML).toContain("New");
        expect(getNode("#profileCompanions").innerHTML).not.toContain("Old");
    });

    test("a late team response cannot overwrite a different player's team", async () => {
        let resolveOther!: (value: ReturnType<typeof response>) => void;
        const otherTeam = new Promise<ReturnType<typeof response>>(resolve => { resolveOther = resolve; });
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: url.split("/").at(-1), name: "Player" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            if (url === "/api/teams/other") return otherTeam;
            if (url === "/api/teams/me") return response({ members: [], capacity: 5 });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("other")', context);
        const pending = runInContext('loadProfileTeam("other")', context);
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/teams/other", { cache: "no-store" }));
        await runInContext('loadProfile("me")', context);
        runInContext('selectProfileTab("team")', context);
        await vi.waitFor(() => expect(getNode("#profileTeamContent").innerHTML).toContain("0/5 companions"));
        resolveOther(response({ members: [{ slot: 1, key: "coinling", name: "Coinling", rarity: "Common", stats: { HP: 38 } }], capacity: 5 }));
        await pending;
        expect(getNode("#profileTeamContent").innerHTML).not.toContain("Coinling");
    });

    test("marks pinned ingredients, hides protected sale controls, and fails closed if pins cannot load", async () => {
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url === "/api/players/me") return response({ id: "me", name: "Player" });
            if (url === "/api/companions/player/me") return response({ companions: [] });
            if (url === "/api/items/player/me") return response({
                items: [
                    { key: "fieldstone", name: "Fieldstone", category: "Material", quantity: 3, price: 5 },
                    { key: "wild_berries", name: "Wild Berries", category: "Consumable", quantity: 1, price: 4 },
                ],
                backpack: { name: "Pouch", used: 4, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const pinFetch = vi.fn().mockResolvedValue(response({ protectItems: true, recipes: [{
            key: "iron_pick", name: "Iron Pick", ingredients: [{ key: "fieldstone", name: "Fieldstone", quantity: 3 }],
        }] }));
        const { context, getNode } = createPage(fetch, { id: "me" }, pinFetch);
        await runInContext('loadProfile("me")', context);
        const html = getNode("#profileItems").innerHTML;
        expect(html).toContain('aria-label="Needed for a pinned recipe"');
        expect(html).not.toContain('Select Fieldstone for sale');
        expect(html).toContain('Select Wild Berries for sale');
        expect(getNode("#profileRecipePinsList").innerHTML).toContain("Fieldstone × 3");
        expect(getNode("#protectRecipeItems").checked).toBe(true);
        pinFetch.mockRejectedValue(new Error("offline"));
        await runInContext('loadProfileItems("me")', context);
        expect(getNode("#profileRecipePinsStatus").textContent).toContain("Selling is unavailable");
        expect(getNode("#profileItems").innerHTML).not.toContain("profile-sell-form");
        expect(getNode("#protectRecipeItems").disabled).toBe(true);
    });

    test("updates ingredient protection and unpins recipes on the owner profile", async () => {
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url === "/api/players/me") return response({ id: "me", name: "Player" });
            if (url === "/api/companions/player/me") return response({ companions: [] });
            if (url === "/api/items/player/me") return response({
                items: [{ key: "fieldstone", name: "Fieldstone", category: "Material", quantity: 1, price: 5 }],
                backpack: { name: "Pouch", used: 1, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        let protectItems = false;
        let recipes = [{ key: "iron_pick", name: "Iron Pick", ingredients: [{ key: "fieldstone", name: "Fieldstone", quantity: 3 }] }];
        const pinFetch = vi.fn(async (_url: string, options?: { method?: string; body?: string }) => {
            if (options?.method === "POST") {
                const body = JSON.parse(options.body!);
                if (body.action === "protection") protectItems = body.protectItems;
                if (body.action === "unpin") recipes = recipes.filter(recipe => recipe.key !== body.recipe);
            }
            return response({ recipes, protectItems });
        });
        const { context, getNode } = createPage(fetch, { id: "me" }, pinFetch);
        await runInContext('loadProfile("me")', context);
        expect(getNode("#profileItems").innerHTML).toContain("Select Fieldstone for sale");
        await runInContext('updateRecipePins({ action: "protection", protectItems: true })', context);
        expect(getNode("#protectRecipeItems").checked).toBe(true);
        expect(getNode("#profileItems").innerHTML).not.toContain("Select Fieldstone for sale");
        await runInContext('updateRecipePins({ action: "unpin", recipe: "iron_pick" })', context);
        expect(getNode("#profileItems").innerHTML).toContain("Select Fieldstone for sale");
        expect(getNode("#profileItems").innerHTML).not.toContain("Needed for a pinned recipe");
    });

    test("loads and saves the owner's detailed overview setting and restores it on failure", async () => {
        let enabled = false;
        let fail = false;
        const fetch = vi.fn(async (url: string, options?: { method?: string; body?: string }) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url === "/api/players/me/settings") {
                if (options?.method === "PUT") {
                    if (fail) return response({ error: "offline" }, false, 500);
                    enabled = JSON.parse(options.body!).detailedOverview;
                }
                return response({ detailedOverview: enabled });
            }
            if (url === "/api/players/me") return response({ id: "me", name: "Player" });
            if (url === "/api/companions/player/me") return response({ companions: [] });
            if (url === "/api/items/player/me") return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], bonuses: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        runInContext('selectProfileTab("settings")', context);
        await vi.waitFor(() => expect(getNode("#detailedOverview").disabled).toBe(false));
        expect(getNode("#detailedOverview").checked).toBe(false);
        getNode("#detailedOverview").checked = true;
        await runInContext("saveDetailedOverviewSetting()", context);
        expect(enabled).toBe(true);
        expect(getNode("#detailedOverviewStatus").textContent).toBe("Setting saved.");
        expect(fetch).toHaveBeenCalledWith("/api/players/me/settings", expect.objectContaining({
            method: "PUT", body: '{"detailedOverview":true}',
        }));
        fail = true;
        getNode("#detailedOverview").checked = false;
        await runInContext("saveDetailedOverviewSetting()", context);
        expect(getNode("#detailedOverview").checked).toBe(true);
        expect(getNode("#detailedOverviewStatus").textContent).toContain("offline");
        expect(getNode("#detailedOverview").disabled).toBe(false);
    });

    test("resizes the embedded skill tree only for trusted frame messages", () => {
        const { context, getNode } = createPage(vi.fn().mockResolvedValue(response([])), null);
        const listener = context.window.addEventListener.mock.calls.find((call: unknown[]) => call[0] === "message")[1];
        const frame = getNode("#profileSkillFrame");
        listener({ origin: "https://other.example", source: frame.contentWindow, data: { type: "skill-tree-height", height: 1300 } });
        listener({ origin: "https://ledger.example", source: {}, data: { type: "skill-tree-height", height: 1300 } });
        expect(frame.style.height).toBe("");
        listener({ origin: "https://ledger.example", source: frame.contentWindow, data: { type: "skill-tree-height", height: 1300.5 } });
        expect(frame.style.height).toBe("1301px");
    });

    test("shows Discord identity and saves a name only on the owner's profile", async () => {
        const fetch = vi.fn(async (url: string, options?: { method?: string; body?: string }) => {
            if (url === "/api/players?view=leaderboard") return response([{ id: "me", name: "Old" }]);
            if (url === "/api/players/me/name" && options?.method === "PUT") {
                expect(JSON.parse(options.body!)).toEqual({ name: "New name" });
                return response({ name: "New name" });
            }
            if (url === "/api/players/me") return response({
                id: "me", name: "Old", experience: 25, requiredXP: 100,
                discord: { username: "discorduser", avatarUrl: "https://cdn.discordapp.com/avatar.png" },
            });
            if (url === "/api/companions/player/me") return response({ companions: [] });
            if (url === "/api/items/player/me") return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], bonuses: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/players?view=leaderboard"));
        await runInContext('loadProfile("me")', context);
        expect(getNode("#profileUsername").textContent).toBe("@discorduser");
        expect(getNode("#profileAvatar").src).toBe("https://cdn.discordapp.com/avatar.png");
        expect(getNode("#profileProgressFill").style.width).toBe("25%");
        expect(getNode("#profileProgressText").textContent).toBe("25 / 100 XP · 25.0%");
        expect(getNode("#profileProgress").setAttribute).toHaveBeenCalledWith("aria-valuenow", "25.0");
        expect(getNode("#profileProgressLevel").textContent).toBe("Prestige 0 · Level 1");
        expect(getNode("#profileNameForm").classList.remove).toHaveBeenCalledWith("hidden");
        getNode("#profileNameInput").value = "New name";
        context.nameEvent = { preventDefault: vi.fn() };
        await runInContext("saveProfileName(nameEvent)", context);
        expect(getNode("#profileName").textContent).toBe("New name");
        expect(getNode("#profileNameStatus").textContent).toBe("Name saved.");
        expect(runInContext("allPlayers[0].name", context)).toBe("New name");
    });

    test("turns on anonymous mode and shows the name other players see", async () => {
        let anonymous = false;
        let fail = false;
        const fetch = vi.fn(async (url: string, options?: { method?: string; body?: string }) => {
            if (url === "/api/players?view=leaderboard") return response([{ id: "me", name: "discorduser" }]);
            if (url === "/api/players/me/anonymous" && options?.method === "PUT") {
                if (fail) return response({ error: "offline" }, false, 500);
                anonymous = JSON.parse(options.body!).anonymous;
                return response({ anonymous, name: "Anonymous" });
            }
            if (url === "/api/players/me") return response({
                id: "me", name: anonymous ? "Anonymous" : "discorduser", anonymous,
                discord: anonymous ? null : { username: "discorduser", avatarUrl: "/avatar.png" },
            });
            if (url === "/api/companions/player/me") return response({ companions: [] });
            if (url === "/api/items/player/me") return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], bonuses: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me", username: "discorduser" });
        await runInContext('loadProfile("me")', context);
        expect(getNode("#anonymousMode").checked).toBe(false);
        getNode("#anonymousMode").checked = true;
        await runInContext("saveAnonymousMode()", context);
        expect(getNode("#profileUsername").textContent).toBe("Discord username hidden");
        expect(getNode("#profileName").textContent).toBe("Anonymous");
        expect(getNode("#anonymousModeStatus").textContent).toContain("“Anonymous”");
        fail = true;
        getNode("#anonymousMode").checked = false;
        await runInContext("saveAnonymousMode()", context);
        expect(getNode("#anonymousMode").checked).toBe(true);
        expect(getNode("#anonymousModeStatus").textContent).toContain("offline");
        expect(getNode("#anonymousMode").disabled).toBe(false);
    });

    test("preserves every overview value in its appropriate group", async () => {
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url === "/api/players/me") return response({
                id: "me", name: "Player", balance: 1234, skillPoints: 7, companionSlots: 2, toolSlots: 3,
                experienceMultiplier: 1.5, balanceMultiplier: 2, prestigeExperienceFlat: 9, prestigeBalanceFlat: 10,
                profileBonuses: { messageRewards: { experience: { multiplier: 1.96875, reward: { min: 78, max: 127 } }, balance: { multiplier: 1.96875, reward: { min: 344, max: 541 } } } },
                prestigeCompanionSpawnMultiplier: 1.2, prestigeCompanionRarityMultiplier: 1.3,
                scavengeWeightMultiplier: 1.4, scavengeRarityMultiplier: 1.6, scavengeExtraFindChance: 0.17,
            });
            if (url === "/api/companions/player/me") return response({ companions: [] });
            if (url === "/api/items/player/me") return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], bonuses: [], toolSlots: 3,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        const html = getNode("#statGrid").innerHTML;
        const expected = [
            ["Balance", "$1,234"], ["Skill points", "7"], ["Companion slots", "2"], ["Tool slots", "3"],
            ["Experience multiplier", "1.97× base"], ["Money multiplier", "1.97× base"],
            ["Regular XP / message", "78–127"], ["Regular money / message", "$344–$541"],
            ["Prestige appearance multiplier", "1.2×"], ["Prestige rarity multiplier", "1.3×"],
            ["Scavenge item bonus", "1.4×"], ["Rare-find bonus", "1.6×"], ["Extra item chance", "17%"],
        ];
        for (const [label, value] of expected) expect(html).toContain(`${label}</dt><dd>${value}</dd>`);
        expect(runInContext("formatProfileMultiplier(1.234)", context)).toBe("1.23");
        expect(runInContext("formatProfileMultiplier(1)", context)).toBe("1.00");
        expect(runInContext("formatProfileRange({ min: 80, max: 80 }, '$')", context)).toBe("$80");
        expect(html.match(/class="overview-group"/g)).toHaveLength(4);
        expect(html).not.toContain("overview-stat-icon");
        expect(getNode("#profileOverviewSummary").innerHTML).toContain("<span>Balance</span><strong>$1,234</strong>");
    });

    test("shows each active temporary effect accurately and removes it on expiry", async () => {
        const now = Date.now();
        const vote = { boost: { multiplier: 1.12, expiresAt: new Date(now + 60000).toISOString() },
            streak: 0, totalVotes: 0, streakRewards: [], milestones: [], milestoneReward: {} };
        const types = ["scavengeRarity", "extraFindChance", "lootboxDrop", "lootboxRarity", "lootboxReward", "lootboxFind"];
        const bonuses = types.map(type => ({ type, multiplier: type === "extraFindChance" ? 0.03 : 1.5, expiresAt: new Date(now + 60000).toISOString() }));
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url === "/api/players/me") return response({ id: "me", name: "Me", votes: vote, profileBonuses: {
                prestige: [{ name: "Prestige XP", description: "Adds 3 XP" }],
                skills: [{ name: "Experience Gain I", description: "Adds 10 XP" }],
                companions: [{ name: "Sparkit", description: "Adds 4 XP" }],
                messageRewards: { experience: { multiplier: 1, reward: { min: 32, max: 57 } },
                    balance: { multiplier: 1, reward: { min: 50, max: 150 } } },
            } });
            if (url === "/api/companions/player/me") return response({ companions: [] });
            if (url === "/api/items/player/me") return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [{ name: "Iron Pick", description: "1.5× chance weight for Material items" }], bonuses, toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        runInContext('selectProfileTab("boosts")', context);
        await vi.waitFor(() => expect(getNode("#profileBoosts").innerHTML).toContain("Treasure recovery"));
        const html = getNode("#profileBoosts").innerHTML;
        for (const text of ["Rare-or-better", "Adds 3% to the extra-item chance", "drop chance",
            "higher-rarity weighting per tier for lootboxes", "higher-rarity weighting per tier for lootbox items and companions",
            "relative to boosts", "Vote boost", "1.12× XP and money rewards.", "Expires in"]) expect(html).toContain(text);
        for (const text of ["Prestige XP", "Experience Gain I", "Sparkit", "Iron Pick", "Material items"]) expect(html).toContain(text);
        expect(html.match(/class="boost-card"/g)).toHaveLength(11);
        expect(getNode("#profileItemBonuses").textContent).toContain("Boosts tab");
        const expiryCallback = context.window.setTimeout.mock.calls.at(-1)[0];
        runInContext(`Date.now = () => ${now + 61000}`, context);
        expiryCallback();
        expect(getNode("#profileBoosts").innerHTML).toContain("No temporary boosts are active");
        expect(getNode("#profileBoosts").innerHTML).not.toContain("Vote boost");
        expect(getNode("#profileBoosts").innerHTML).toContain("Experience Gain I");
    });

    test("refreshes message rewards when the vote boost expires", async () => {
        const now = 1_800_000_000_000;
        let expired = false;
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url === "/api/players/me") return response({
                id: "me", name: "Me",
                votes: { boost: expired ? null : { multiplier: 1.5, expiresAt: new Date(now + 1000).toISOString() },
                    streak: 0, totalVotes: 0, streakRewards: [], milestones: [], milestoneReward: {} },
                profileBonuses: { messageRewards: {
                    experience: { multiplier: expired ? 1 : 1.5, reward: expired ? { min: 15, max: 40 } : { min: 22, max: 60 } },
                    balance: { multiplier: expired ? 1 : 1.5, reward: expired ? { min: 50, max: 150 } : { min: 75, max: 225 } },
                } },
            });
            if (url === "/api/companions/player/me") return response({ companions: [] });
            if (url === "/api/items/player/me") return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], bonuses: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        runInContext(`Date.now = () => ${now}`, context);
        await runInContext('loadProfile("me")', context);
        expect(getNode("#statGrid").innerHTML).toContain("22–60");
        const expiry = context.window.setTimeout.mock.calls.find(call => call[1] === 1000)?.[0];
        expect(expiry).toBeDefined();
        expired = true;
        runInContext(`Date.now = () => ${now + 1000}`, context);
        await expiry();
        expect(getNode("#statGrid").innerHTML).toContain("15–40");
        expect(getNode("#statGrid").innerHTML).toContain("$50–$150");
        expect(getNode("#statGrid").innerHTML).toContain("1.00× base");
    });

    test("reports unavailable vote status instead of claiming boosted rewards", () => {
        const { context, getNode } = createPage(vi.fn().mockResolvedValue(response([])), null);
        runInContext("renderProfileOverview({ profileBonuses: { messageRewards: null }, votes: null })", context);
        expect(getNode("#statGrid").innerHTML).toContain("Message rewards (vote status unavailable)");
        expect(getNode("#statGrid").innerHTML).toContain("Regular XP / message</dt><dd>Unavailable</dd>");
        runInContext("renderProfileBoosts([], { prestige: [], skills: [], companions: [], tools: [], voteStatusKnown: false })", context);
        expect(getNode("#profileBoosts").innerHTML).toContain("Vote boost status unavailable.");
    });

    test("counts down live, handles long durations, and removes only expired boosts", () => {
        const now = 1_800_000_000_000;
        const { context, getNode } = createPage(vi.fn().mockResolvedValue(response([])), null);
        runInContext(`Date.now = () => ${now}; renderProfileBoosts([
            { type: 'scavengeRarity', multiplier: 2, expiresAt: '${new Date(now + 2500).toISOString()}' },
            { type: 'lootboxDrop', multiplier: 2, expiresAt: '${new Date(now + 90061000).toISOString()}' }
        ])`, context);
        const html = getNode("#profileBoosts").innerHTML;
        expect(html).toContain("Expires in 3s");
        expect(html).toContain("Expires in 1d 1h 1m 1s");
        expect(html).toContain('aria-live="off"');
        expect(context.window.setTimeout.mock.calls.at(-1)[1]).toBe(1000);
        const short = { dataset: { boostExpires: String(now + 2500) }, textContent: "" };
        const long = { dataset: { boostExpires: String(now + 90061000) }, textContent: "" };
        getNode("#profileBoosts").querySelectorAll.mockReturnValue([short, long]);
        const tick = context.window.setTimeout.mock.calls.at(-1)[0];
        runInContext(`Date.now = () => ${now + 1000}`, context);
        tick();
        expect(short.textContent).toBe("Expires in 2s");
        expect(long.textContent).toBe("Expires in 1d 1h 1m 0s");
        const nextTick = context.window.setTimeout.mock.calls.at(-1)[0];
        runInContext(`Date.now = () => ${now + 2500}`, context);
        nextTick();
        expect(getNode("#profileBoosts").innerHTML).not.toContain("Rare finds");
        expect(getNode("#profileBoosts").innerHTML).toContain("Lootbox hunter");
    });

    test("stops countdowns and ignores an in-flight boost refresh when leaving the tab", async () => {
        let finish!: (value: ReturnType<typeof response>) => void;
        const pendingItems = new Promise<ReturnType<typeof response>>(resolve => { finish = resolve; });
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/items/player/me") return pendingItems;
            if (url === "/api/players/me") return response({ profileBonuses: { prestige: [], skills: [], companions: [] } });
            return response([]);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        runInContext("profileId = 'me'; profileTab = 'boosts'", context);
        const pending = runInContext("loadProfileBoosts('me')", context) as Promise<void>;
        runInContext("selectProfileTab('overview')", context);
        expect(context.window.clearTimeout).toHaveBeenCalled();
        finish(response({ bonuses: [{ type: "lootboxDrop", multiplier: 2, expiresAt: new Date(Date.now() + 60000).toISOString() }], equippedTools: [] }));
        await pending;
        expect(getNode("#profileBoosts").innerHTML).not.toContain("Lootbox hunter");
    });

    test("boost refresh reports errors and ignores responses for another profile", async () => {
        let resolveOld!: (value: ReturnType<typeof response>) => void;
        const old = new Promise<ReturnType<typeof response>>(resolve => { resolveOld = resolve; });
        let delayed = false;
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: url.split("/").at(-1), name: "Player" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url === "/api/items/player/other" && delayed) return old;
            if (url === "/api/items/player/me" && delayed) return response({}, false, 503);
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], bonuses: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("other")', context);
        delayed = true;
        const pending = runInContext('loadProfileBoosts("other")', context) as Promise<void>;
        delayed = false;
        await runInContext('loadProfile("me")', context);
        delayed = true;
        await runInContext('loadProfileBoosts("me")', context);
        expect(getNode("#profileBoosts").textContent).toContain("503");
        resolveOld(response({ bonuses: [{ type: "lootboxDrop", multiplier: 2, expiresAt: new Date(Date.now() + 60000).toISOString() }] }));
        await pending;
        expect(getNode("#profileBoosts").textContent).toContain("503");
    });

    test("labels unfamiliar boost effects without injecting markup", () => {
        const { context, getNode } = createPage(vi.fn().mockResolvedValue(response([])), null);
        runInContext(`renderProfileBoosts([{ type: "<script>", multiplier: 2, expiresAt: "invalid" }])`, context);
        expect(getNode("#profileBoosts").innerHTML).toContain("Unknown boost");
        expect(getNode("#profileBoosts").innerHTML).toContain("&lt;script&gt;");
        expect(getNode("#profileBoosts").innerHTML).toContain("Expiry unavailable");
    });

    test("shows bounded XP percentages when the requirement is zero or progress exceeds it", async () => {
        let experience = 10;
        let requiredXP = 0;
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: "me", name: "Player", experience, requiredXP });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], bonuses: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/players?view=leaderboard"));
        await runInContext('loadProfile("me")', context);
        expect(getNode("#profileProgressText").textContent).toBe("10 / 0 XP · 0.0%");
        expect(getNode("#profileProgressFill").style.width).toBe("0%");
        experience = 150;
        requiredXP = 100;
        await runInContext('loadProfile("me")', context);
        expect(getNode("#profileProgressText").textContent).toBe("150 / 100 XP · 100.0%");
        expect(getNode("#profileProgress").setAttribute).toHaveBeenLastCalledWith("aria-valuenow", "100.0");
    });

    test("switches tabs, embeds the correct skill tree, and hides settings for other profiles", async () => {
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({
                id: url.split("/").at(-1), name: "Player", prestige: 2, level: 13, experience: 395, requiredXP: 974,
            });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], backpack: { name: "Pouch", used: 0, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 }, equippedTools: [], bonuses: [], toolSlots: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/players?view=leaderboard"));
        await runInContext('loadProfile("me")', context);
        expect(getNode("#profileProgressLevel").textContent).toBe("Prestige 2 · Level 13");
        expect(getNode("#profileProgressText").textContent).toBe("395 / 974 XP · 40.6%");
        const overview = getNode("#statGrid").innerHTML;
        for (const label of [
            "Resources", "Message rewards", "Companion bonuses", "Scavenging bonuses", "Balance", "Skill points",
            "Experience multiplier", "Money multiplier", "Regular XP / message", "Regular money / message",
            "Prestige appearance multiplier", "Prestige rarity multiplier", "Companion slots", "Tool slots",
            "Scavenge item bonus", "Rare-find bonus", "Extra item chance",
        ]) expect(overview).toContain(label);
        expect(getNode("#statGrid").innerHTML).not.toContain("<label>Prestige</label>");
        expect(getNode("#statGrid").innerHTML).not.toContain("<label>Level</label>");
        expect(getNode("#statGrid").innerHTML).not.toContain("<label>Experience</label>");
        expect(getNode("#profileTab-settings").classList.remove).toHaveBeenCalledWith("hidden");

        const frameLoad = getNode("#profileSkillFrame").addEventListener.mock.calls.find(call => call[0] === "load")?.[1];
        const postMessage = vi.fn();
        getNode("#profileSkillFrame").contentWindow = { postMessage };
        context.document.documentElement = { dataset: { theme: "light" } };
        frameLoad();
        expect(postMessage).toHaveBeenCalledWith({ type: "ledger-theme", theme: "light" }, "https://ledger.example");

        const keydown = getNode("#profileTab-overview").addEventListener.mock.calls.find(call => call[0] === "keydown")?.[1];
        const keyEvent = { key: "ArrowRight", preventDefault: vi.fn() };
        keydown(keyEvent);
        expect(keyEvent.preventDefault).toHaveBeenCalledOnce();
        expect(getNode("#profileTab-companions").focus).toHaveBeenCalledOnce();
        expect(getNode("#profileTab-companions").tabIndex).toBe(0);
        expect(getNode("#profileTab-overview").tabIndex).toBe(-1);
        runInContext('selectProfileTab("skills")', context);
        expect(getNode("#profileSkillFrame").src).toBe("/skills?embed=1");
        expect(getNode("#profilePanel-skills").classList.toggle).toHaveBeenLastCalledWith("hidden", false);
        expect(getNode("#profileTab-skills").setAttribute).toHaveBeenLastCalledWith("aria-selected", "true");
        runInContext('selectProfileTab("items")', context);
        await vi.waitFor(() => expect(fetch.mock.calls.some(call => call[0] === "/api/players/me" && call[1]?.cache === "no-store")).toBe(true));
        expect(getNode("#profilePanel-items").classList.toggle).toHaveBeenLastCalledWith("hidden", false);

        await runInContext('loadProfile("other")', context);
        expect(getNode("#profileTab-settings").classList.add).toHaveBeenCalledWith("hidden");
        runInContext('selectProfileTab("settings")', context);
        expect(runInContext("profileTab", context)).toBe("overview");
        runInContext('selectProfileTab("skills")', context);
        expect(getNode("#profileSkillFrame").src).toBe("/skills?embed=1&player=other");
        expect(getNode("#openSkillTree").href).toBe("/skills?player=other");
    });

    test("moves the signed-in player to the top while keeping their leaderboard rank", async () => {
        const players = [
            { id: "top", name: "Top", prestige: 5, level: 1 },
            { id: "me", name: "Me", prestige: 3, level: 1 },
            { id: "last", name: "Last", prestige: 1, level: 1 },
        ];
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response(players);
            throw new Error(`Unexpected request: ${url}`);
        });
        const { getNode } = createPage(fetch, { id: "me" }, undefined, "leaderboard");

        await vi.waitFor(() => expect(getNode("#playersBody").innerHTML).toContain('id="current-player-row"'));

        const rows = getNode("#playersBody").innerHTML.match(/<tr[\s\S]*?<\/tr>/g) ?? [];
        expect(rows[0]).toContain("Me");
        expect(rows[0]).toContain("#2");
        expect(rows[1]).toContain("Top");
        expect(rows[2]).toContain("Last");
    });

    test("shows badges on profiles, not leaderboard rows", async () => {
        const players = [
            { id: "money-1", name: "Money One", prestige: 8, balance: 900, experience: 100 },
            { id: "xp-1", name: "XP One", prestige: 7, balance: 100, experience: 900 },
            { id: "developer", name: "Developer", prestige: 6, balance: 50, experience: 50, badges: { developer: true } },
            { id: "money-2", name: "Money Two", prestige: 5, balance: 800, experience: 200 },
            { id: "artist", name: "Artist", prestige: 4, balance: 40, experience: 40, badges: { artist: true } },
            { id: "xp-2", name: "XP Two", prestige: 3, balance: 200, experience: 800 },
            { id: "money-3", name: "Money Three", prestige: 2, balance: 700, experience: 300 },
            { id: "xp-3", name: "XP Three", prestige: 1, balance: 300, experience: 700 },
        ];
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response(players);
            throw new Error(`Unexpected request: ${url}`);
        });
        const { getNode } = createPage(fetch, null, undefined, "leaderboard");

        await vi.waitFor(() => expect(getNode("#playersBody").innerHTML).toContain("XP Three"));

        const rows = getNode("#playersBody").innerHTML.match(/<tr[\s\S]*?<\/tr>/g) ?? [];
        const rowFor = (id: string) => rows.find(row => row.includes(`/profile?id=${id}`)) ?? "";
        expect(rowFor("money-1")).not.toContain("Money #");
        expect(rowFor("xp-1")).not.toContain("XP #");
        expect(rowFor("developer")).not.toContain('title="Developer"');
        expect(rowFor("artist")).not.toContain('title="Artist"');

        const profileFetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response(players);
            if (url === "/api/players/developer") return response({
                id: "developer", name: "Developer", badges: { developer: true, artist: true, moneyRank: 2, xpRank: 3 },
            });
            if (url === "/api/players/other") return response({
                id: "other", name: "Other", badges: { developer: false, artist: false, moneyRank: null, xpRank: null },
            });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url.startsWith("/api/items/player/")) return response({ items: [], equippedTools: [], bonuses: [], lootboxes: {} });
            throw new Error(`Unexpected request: ${url}`);
        });
        const profile = createPage(profileFetch, null);
        await runInContext('loadProfile("developer")', profile.context);
        const badges = profile.getNode("#profileBadges").innerHTML;
        expect(badges).toContain('aria-label="Developer"');
        expect(badges).toContain('src="/api/credits/developer-badge"');
        expect(badges).toContain('aria-label="Artist"');
        expect(badges).toContain('src="/api/credits/artist-badge"');
        expect(badges).toContain('aria-label="Money rank #2"');
        expect(badges).toContain('aria-label="XP rank #3"');
        expect(badges).toContain('src="/api/credits/money-rank-2-badge"');
        expect(badges).toContain('src="/api/credits/xp-rank-3-badge"');
        await runInContext('loadProfile("other")', profile.context);
        expect(profile.getNode("#profileBadges").innerHTML).toBe("");
    });

    test("shows another player's read-only tree and named companions", async () => {
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url === "/api/players/other") return response({ id: "other", name: "Other", balance: 0, experience: 1234, requiredXP: 5678 });
            if (url === "/api/companions/player/other") return response({ companions: [
                { key: "mossprout", name: "Mossprout", rarity: "Common", quantity: 3, equipped: true,
                    imageUrl: "/api/companions/image/mossprout" },
                { key: "<old>", name: null, rarity: null, quantity: 1, equipped: false },
            ] });
            if (url === "/api/items/player/other") return response({
                items: [{ key: "iron_ore", name: "Iron Ore", category: "Material", rarity: "Uncommon", quantity: 4, price: 18 }],
                equippedTools: [], bonuses: [], toolSlots: 1, backpack: { name: "Small Pouch", used: 4, capacity: 10 }, lootboxes: { boxes: 2, boosts: 1 },
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/players?view=leaderboard"));
        await runInContext('loadProfile("other")', context);
        expect(getNode("#openSkillTree").href).toBe("/skills?player=other");
        expect(getNode("#openSkillTree").textContent).toBe("View skill tree");
        expect(getNode("#profileProgressText").textContent).toBe("1,234 / 5,678 XP · 21.7%");
        expect(getNode("#statGrid").innerHTML).not.toContain("1,234/5,678 XP");
        expect(getNode("#profileCompanions").innerHTML).toContain('data-companion-group="mossprout"');
        expect(getNode("#profileCompanions").innerHTML).toContain('profile-companion-summary has-image rarity-common');
        expect(getNode("#profileCompanions").innerHTML).toContain('src="/api/companions/image/mossprout"');
        expect(getNode("#profileCompanions").innerHTML).toContain('profile-companion-summary rarity-retired');
        expect(getNode("#profileCompanions").innerHTML).toContain("Mossprout</button>");
        expect(getNode("#profileCompanions").innerHTML).toContain("3 owned · Equipped");
        expect(getNode("#profileCompanions").innerHTML).toContain("&lt;old&gt; (retired)");
        expect(getNode("#profileCompanions").innerHTML).not.toContain("<old>");
        expect(getNode("#profileItems").innerHTML).toContain('/item?key=iron_ore');
        expect(getNode("#profileItems").innerHTML).toContain("4 owned");
        expect(getNode("#profileItems").innerHTML).not.toContain("profile-sell-form");
        expect(getNode("#profileBackpack").textContent).toBe("Small Pouch: 4/10 slots used");
        expect(getNode("#profileLootboxes").textContent).toBe("Lootboxes: 2 · Unused lootbox boosts: 1");
    });

    test("collection cards show escaped effects for companions, tools, and consumables on any profile", async () => {
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: url.split("/").at(-1), name: "Player" });
            if (url.endsWith("/instances")) return response({ companions: [
                { id: "1", key: "mossprout", name: "Mossprout", gender: "M", potential: { HP: 1 }, effect: "Grants 5% more XP <bonus>." },
            ] });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [
                { key: "mossprout", name: "Mossprout", quantity: 1, equipped: false, effect: "Grants 5% more XP <bonus>." },
                { key: "retired", name: null, quantity: 1, effect: null },
            ] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [
                    { key: "iron_pick", name: "Iron Pick", category: "Tool", quantity: 1, effect: "When equipped: 1.8× chance weight for Material items." },
                    { key: "wild_berries", name: "Wild Berries", category: "Consumable", quantity: 1, effect: "When used: Increases Rare-or-better item weights by 1.05× for 20 minutes." },
                    { key: "fieldstone", name: "Fieldstone", category: "Material", quantity: 1, effect: null },
                ],
                equippedTools: [], bonuses: [], toolSlots: 1,
                backpack: { name: "Pouch", used: 3, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 },
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        for (const id of ["me", "other"]) {
            await runInContext(`loadProfile("${id}")`, context);
            await runInContext('profileCompanionGroup="mossprout"; loadProfileCompanionInstances(profileId, companionRequest)', context);
            const companions = getNode("#profileCompanions").innerHTML;
            const items = getNode("#profileItems").innerHTML;
            expect(companions).toContain("<strong>When equipped:</strong> Grants 5% more XP &lt;bonus&gt;.");
            expect(companions).not.toContain("<bonus>");
            expect(companions.match(/<strong>When equipped:<\/strong>/g)).toHaveLength(1);
            expect(items).toContain("When equipped: 1.8× chance weight for Material items.");
            expect(items).toContain("When used: Increases Rare-or-better item weights by 1.05× for 20 minutes.");
            expect(items.match(/class="profile-collection-effect"/g)).toHaveLength(2);
        }
    });

    test("owner can equip and unequip tools and choose or cancel companion replacements", async () => {
        let equippedTool = false;
        let equippedCompanion = "mossprout";
        const fetch = vi.fn(async (url: string, options?: { body?: string }) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: url.split("/").at(-1), name: "Player" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [
                { key: "mossprout", name: "Mossprout", quantity: 1, equipped: equippedCompanion === "mossprout" },
                { key: "sparkit", name: "Sparkit", quantity: 1, equipped: equippedCompanion === "sparkit" },
            ] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [{ key: "iron_pick", name: "Iron Pick", category: "Tool", quantity: 1 }],
                equippedTools: equippedTool ? [{ key: "iron_pick", name: "Iron Pick" }] : [],
                bonuses: [], toolSlots: 1, backpack: { name: "Pouch", used: 1, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 },
            });
            if (url === "/api/equipment") {
                const request = JSON.parse(options!.body!);
                if (request.kind === "companion" && !request.replace) return response({ status: "full", equipped: [
                    { key: "mossprout", name: "Mossprout" }, { key: "coinling", name: "Coinling" },
                ] }, false, 409);
                if (request.kind === "companion") equippedCompanion = request.key;
                else equippedTool = request.action === "equip";
                return response({ status: request.action === "equip" ? "equipped" : "unequipped" });
            }
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        expect(getNode("#profileCompanions").innerHTML).not.toContain('data-equipment-action');
        expect(getNode("#profileItems").innerHTML).toContain('data-equipment-action="equip"');
        const click = async (dataset: object) => {
            const button = { dataset, disabled: false };
            context.equipmentEvent = { target: { closest: () => button } };
            await runInContext("changeProfileEquipment(equipmentEvent)", context);
        };
        await click({ equipmentKind: "tool", equipmentKey: "iron_pick", equipmentName: "Iron Pick", equipmentAction: "equip" });
        expect(getNode("#profileItems").innerHTML).toContain("1 owned · Equipped");
        expect(getNode("#profileToolEquipmentStatus").textContent).toBe("Equipped Iron Pick.");
        await click({ equipmentKind: "tool", equipmentKey: "iron_pick", equipmentName: "Iron Pick", equipmentAction: "unequip" });
        expect(getNode("#profileToolEquipmentStatus").textContent).toBe("Unequipped Iron Pick.");
        await click({ equipmentKind: "companion", equipmentKey: "sparkit", equipmentName: "Sparkit", equipmentAction: "equip" });
        const confirm = getNode("#profileCompanionEquipmentConfirm");
        expect(confirm.innerHTML).toContain("Replace Mossprout");
        expect(confirm.innerHTML).toContain("Replace Coinling");
        await click({ equipmentKind: "companion", equipmentAction: "cancel" });
        expect(confirm.innerHTML).toBe("");
        expect(equippedCompanion).toBe("mossprout");
        await click({ equipmentKind: "companion", equipmentKey: "sparkit", equipmentName: "Sparkit", equipmentAction: "equip" });
        await click({ equipmentKind: "companion", equipmentKey: "sparkit", equipmentName: "Sparkit", equipmentAction: "replace", equipmentReplace: "coinling" });
        expect(equippedCompanion).toBe("sparkit");
        expect(getNode("#profileCompanionEquipmentStatus").textContent).toBe("Equipped Sparkit.");
        expect(JSON.parse(fetch.mock.calls.filter(call => call[0] === "/api/equipment").at(-1)![1]!.body!)).toEqual({
            kind: "companion", action: "equip", key: "sparkit", replace: "coinling",
        });
        await runInContext('loadProfile("other")', context);
        expect(getNode("#profileItems").innerHTML).not.toContain("profile-equipment-button");
        expect(getNode("#profileCompanions").innerHTML).not.toContain("profile-equipment-button");
    });

    test("owner can use a consumable and sell selected items together", async () => {
        let used = false;
        const fetch = vi.fn(async (url: string, options?: { body?: string }) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: url.split("/").at(-1), name: "Player" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [
                    { key: "wild_berries", name: "Wild Berries", category: "Consumable", quantity: used ? 1 : 2, price: 4, usable: true },
                    { key: "iron_pick", name: "Iron Pick", category: "Tool", quantity: 1, price: 100, usable: false },
                ],
                equippedTools: [{ key: "iron_pick", name: "Iron Pick" }], bonuses: [], toolSlots: 1,
                backpack: { name: "Pouch", used: 3, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 },
            });
            if (url === "/api/items/use") {
                expect(JSON.parse(options!.body!)).toEqual({ item: "wild_berries" });
                used = true;
                return response({ item: "Wild Berries", effect: "Increases Rare-or-better item weights by 1.05×", durationMinutes: 20 });
            }
            if (url === "/api/items/sell-batch") {
                expect(JSON.parse(options!.body!)).toEqual({ items: [{ item: "wild_berries", quantity: 1, expectedPrice: 4 }] });
                return response({ proceeds: 4, items: [{ item: "Wild Berries", quantity: 1, unequipped: false }] });
            }
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        expect(getNode("#profileItems").innerHTML).toContain('data-use-item="wild_berries"');
        expect(getNode("#profileItems").innerHTML).not.toContain('data-use-item="iron_pick"');
        expect(getNode("#profileItems").innerHTML).not.toContain('aria-label="Select Iron Pick for sale"');
        expect(getNode("#profileItems").innerHTML).not.toContain('data-tool="true"');
        expect(getNode("#profileItems").innerHTML).not.toContain('type="checkbox"');
        const button = { dataset: { useItem: "wild_berries" }, disabled: false };
        context.useEvent = { target: { closest: () => button } };
        await runInContext("useProfileItem(useEvent)", context);
        expect(getNode("#profileUseStatus").textContent).toContain("Used Wild Berries");
        expect(getNode("#profileItems").innerHTML).toContain("1 owned");
        const selected = [saleSelection("wild_berries", "1", "1", 4), saleSelection("iron_pick", "1", "1", 100)];
        getNode("#profileItems").querySelectorAll.mockReturnValue(selected.map(entry => entry.button));
        await runInContext("sellSelectedProfileItems()", context);
        expect(getNode("#profileSaleStatus").textContent).toContain("1 × Wild Berries for $4");
        expect(getNode("#profileSaleStatus").textContent).not.toContain("Iron Pick");
        await runInContext('loadProfile("other")', context);
        expect(getNode("#profileItems").innerHTML).not.toContain('data-use-item=');
        expect(getNode("#profileItems").innerHTML).not.toContain("bulk sale");
    });

    test("reports XP and level-ups after using an XP consumable", async () => {
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: "me", name: "Player" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [{ key: "flat_xp_tome_common", name: "Common XP Tome", category: "Consumable", quantity: 1, price: 12, usable: true }],
                equippedTools: [], bonuses: [], toolSlots: 1,
                backpack: { name: "Pouch", used: 1, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 },
            });
            if (url === "/api/items/use") return response({
                item: "Common XP Tome", experienceAwarded: 125, level: 2, levelsGained: 1, skillPointsGained: 1,
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        expect(getNode("#profileItems").innerHTML).toContain('data-use-item="flat_xp_tome_common"');
        context.useEvent = { target: { closest: () => ({ dataset: { useItem: "flat_xp_tome_common" }, disabled: false }) } };
        await runInContext("useProfileItem(useEvent)", context);
        expect(getNode("#profileUseStatus").textContent).toBe("Used Common XP Tome: gained 125 XP. Reached level 2 and gained 1 skill point.");
    });

    test("bulk sale rejects invalid selections, suppresses duplicates, and reports stale inventory", async () => {
        let resolveSale!: (value: ReturnType<typeof response>) => void;
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: "me", name: "Player" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], equippedTools: [], bonuses: [], toolSlots: 1,
                backpack: { name: "Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 },
            });
            if (url === "/api/items/sell-batch") return new Promise<ReturnType<typeof response>>(resolve => { resolveSale = resolve; });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        await runInContext("sellSelectedProfileItems()", context);
        expect(getNode("#profileSaleStatus").textContent).toContain("Select at least one");
        const selected = saleSelection("wild_berries", "2", "1", 4);
        getNode("#profileItems").querySelectorAll.mockReturnValue([selected.button]);
        await runInContext("sellSelectedProfileItems()", context);
        expect(getNode("#profileSaleStatus").textContent).toContain("whole number");
        selected.form.elements.quantity.value = "1";
        const pending = runInContext("sellSelectedProfileItems()", context) as Promise<void>;
        await runInContext("sellSelectedProfileItems()", context);
        expect(fetch.mock.calls.filter(call => call[0] === "/api/items/sell-batch")).toHaveLength(1);
        resolveSale(response({ error: "You only own 0 of Wild Berries. Nothing was sold." }, false, 409));
        await pending;
        expect(getNode("#profileSaleStatus").textContent).toContain("Nothing was sold");
    });

    test("bulk selection excludes tools from the sale total", async () => {
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: "me", name: "Player" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], equippedTools: [], bonuses: [], toolSlots: 1,
                backpack: { name: "Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 },
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        const entries = [saleSelection("wild_berries", "1", "3", 4, false), saleSelection("iron_pick", "1", "1", 100, false)];
        getNode("#profileItems").querySelectorAll.mockImplementation((selector: string) =>
            entries.map(entry => entry.button).filter(button => !selector.includes('[aria-pressed="true"]') || button.getAttribute() === "true"));
        context.selectEvent = { target: { closest: () => entries[0].button } };
        runInContext("toggleSaleSelection(selectEvent)", context);
        expect(entries[0].button.getAttribute()).toBe("true");
        expect(entries[0].card.classList.toggle).toHaveBeenLastCalledWith("is-selected", true);
        expect(getNode("#profileBulkSale").classList.toggle).toHaveBeenLastCalledWith("hidden", false);
        expect(getNode("#sellSelectedItems").textContent).toBe("Sell selected items · $4");
        entries[0].form.elements.quantity.value = "3";
        const listener = getNode("#profileItems").addEventListener.mock.calls.find(call => call[0] === "input")![1];
        listener({ target: { matches: () => true } });
        expect(getNode("#sellSelectedItems").textContent).toBe("Sell selected items · $12");
        entries[0].form.elements.quantity.value = "4";
        listener({ target: { matches: () => true } });
        expect(getNode("#sellSelectedItems").disabled).toBe(true);
        expect(getNode("#sellSelectedItems").textContent).toContain("Check quantities");
        runInContext("toggleSaleSelection(selectEvent)", context);
        expect(entries[0].button.getAttribute()).toBe("false");
        expect(getNode("#profileBulkSale").classList.toggle).toHaveBeenLastCalledWith("hidden", true);
    });

    test("Ctrl+A and Cmd+A select all only in the owner's Items tab and outside editable fields", async () => {
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: url.split("/").at(-1), name: "Player" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], equippedTools: [], bonuses: [], toolSlots: 1,
                backpack: { name: "Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 },
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        const entries = [saleSelection("wild_berries", "2", "3", 4, false)];
        getNode("#profileItems").querySelectorAll.mockImplementation((selector: string) =>
            entries.map(entry => entry.button).filter(button => !selector.includes('[aria-pressed="true"]') || button.getAttribute() === "true"));
        getNode("#profileView").classList.contains.mockReturnValue(false);
        const preventDefault = vi.fn();
        context.selectAllEvent = { key: "a", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false,
            target: { closest: () => null }, preventDefault };
        runInContext("selectAllSaleItems(selectAllEvent)", context);
        expect(preventDefault).not.toHaveBeenCalled();
        runInContext('selectProfileTab("items")', context);
        runInContext("selectAllSaleItems(selectAllEvent)", context);
        expect(preventDefault).toHaveBeenCalledOnce();
        expect(entries.every(entry => entry.button.getAttribute() === "true")).toBe(true);
        expect(getNode("#sellSelectedItems").textContent).toBe("Sell selected items · $8");
        entries[0].button.setAttribute("aria-pressed", "false");
        context.selectAllEvent = { key: "a", ctrlKey: false, metaKey: true, altKey: false, shiftKey: false,
            target: { closest: () => null }, preventDefault };
        runInContext("selectAllSaleItems(selectAllEvent)", context);
        expect(preventDefault).toHaveBeenCalledTimes(2);
        expect(entries[0].button.getAttribute()).toBe("true");
        context.selectAllEvent = { key: "a", ctrlKey: false, metaKey: true, altKey: false, shiftKey: false,
            target: { closest: () => ({}) }, preventDefault };
        runInContext("selectAllSaleItems(selectAllEvent)", context);
        expect(preventDefault).toHaveBeenCalledTimes(2);
        await runInContext('loadProfile("other")', context);
        runInContext('selectProfileTab("items")', context);
        context.selectAllEvent.target.closest = () => null;
        runInContext("selectAllSaleItems(selectAllEvent)", context);
        expect(preventDefault).toHaveBeenCalledTimes(2);
    });

    test("item use reports stale inventory and ignores late responses after profile switches", async () => {
        let delayed = false;
        let resolveUse!: (value: ReturnType<typeof response>) => void;
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: url.split("/").at(-1), name: "Player" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], equippedTools: [], bonuses: [], toolSlots: 1,
                backpack: { name: "Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 },
            });
            if (url === "/api/items/use") return delayed
                ? new Promise<ReturnType<typeof response>>(resolve => { resolveUse = resolve; })
                : response({ error: "You no longer own that item." }, false, 409);
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        const button = { dataset: { useItem: "wild_berries" }, disabled: false };
        context.useEvent = { target: { closest: () => button } };
        await runInContext("useProfileItem(useEvent)", context);
        expect(getNode("#profileUseStatus").textContent).toContain("You no longer own that item");
        delayed = true;
        const pending = runInContext("useProfileItem(useEvent)", context) as Promise<void>;
        await runInContext("useProfileItem(useEvent)", context);
        expect(fetch.mock.calls.filter(call => call[0] === "/api/items/use")).toHaveLength(2);
        await runInContext('loadProfile("other")', context);
        await runInContext('loadProfile("me")', context);
        resolveUse(response({ item: "Wild Berries", effect: "Bonus", durationMinutes: 20 }));
        await pending;
        expect(getNode("#profileUseStatus").textContent).toBe("");
    });

    test("equipment errors are explicit, duplicates blocked, and late responses cannot alter a switched profile", async () => {
        let resolveEquipment!: (value: ReturnType<typeof response>) => void;
        let delayed = false;
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url.startsWith("/api/players/")) return response({ id: url.split("/").at(-1), name: "Player" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [], equippedTools: [], bonuses: [], toolSlots: 1,
                backpack: { name: "Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 },
            });
            if (url === "/api/equipment") {
                if (delayed) return new Promise<ReturnType<typeof response>>(resolve => { resolveEquipment = resolve; });
                return response({ status: "stale", error: "Your equipment changed." }, false, 409);
            }
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await runInContext('loadProfile("me")', context);
        const button = { dataset: { equipmentKind: "tool", equipmentKey: "iron_pick", equipmentName: "Iron Pick", equipmentAction: "equip" }, disabled: false };
        context.equipmentEvent = { target: { closest: () => button } };
        await runInContext("changeProfileEquipment(equipmentEvent)", context);
        expect(getNode("#profileToolEquipmentStatus").textContent).toContain("Your equipment changed");
        delayed = true;
        const pending = runInContext("changeProfileEquipment(equipmentEvent)", context) as Promise<void>;
        await runInContext("changeProfileEquipment(equipmentEvent)", context);
        expect(fetch.mock.calls.filter(call => call[0] === "/api/equipment")).toHaveLength(2);
        await runInContext('loadProfile("other")', context);
        await runInContext('loadProfile("me")', context);
        resolveEquipment(response({ status: "full", equipped: [{ key: "field_satchel", name: "Field Satchel" }] }, false, 409));
        await pending;
        expect(getNode("#profileToolEquipmentConfirm").innerHTML).toBe("");
        expect(getNode("#profileToolEquipmentStatus").textContent).toBe("");
    });

    test("own inventory has sale controls and refreshes after a successful sale", async () => {
        let sold = false;
        const fetch = vi.fn(async (url: string, options?: { method?: string; body?: string }) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url === "/api/players/me") return response({ id: "me", name: "Me", balance: sold ? 18 : 0 });
            if (url === "/api/companions/player/me") return response({ companions: [] });
            if (url === "/api/items/player/me") return response({
                items: [{ key: "iron_ore", name: "Iron Ore", category: "Material", rarity: "Uncommon", quantity: sold ? 1 : 2, price: 18 }],
                equippedTools: [], bonuses: [], toolSlots: 1, backpack: { name: "Small Pouch", used: sold ? 1 : 2, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 },
            });
            if (url === "/api/items/sell" && options?.method === "POST") {
                expect(JSON.parse(options.body!)).toEqual({ item: "iron_ore", quantity: 1, expectedPrice: 18 });
                sold = true;
                return response({ item: "Iron Ore", quantity: 1, proceeds: 18, unequipped: false });
            }
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/players?view=leaderboard"));
        await runInContext('loadProfile("me")', context);
        expect(getNode("#profileItems").innerHTML).toContain('class="profile-sell-form"');
        expect(getNode("#profileItems").innerHTML).toContain("Sell for $18 each");
        const button = { disabled: false };
        const event = {
            preventDefault: vi.fn(),
            target: { matches: () => true, elements: { quantity: { value: "1", max: "2" } },
                dataset: { item: "iron_ore", price: "18" }, querySelector: () => button },
        };
        context.saleEvent = event;
        await runInContext("sellProfileItem(saleEvent)", context);
        expect(event.preventDefault).toHaveBeenCalledOnce();
        expect(getNode("#profileSaleStatus").textContent).toContain("Sold 1 × Iron Ore for $18");
        expect(getNode("#profileItems").innerHTML).toContain("1 owned");
        expect(getNode("#profileBackpack").textContent).toContain("1/10");
        expect(getNode("#statGrid").innerHTML).toContain("$18");
    });

    test("tool sales require browser confirmation and send explicit confirmation", async () => {
        const fetch = vi.fn(async (url: string, options?: { method?: string; body?: string }) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url === "/api/players/me") return response({ id: "me", name: "Me", balance: 50 });
            if (url === "/api/companions/player/me") return response({ companions: [] });
            if (url === "/api/items/player/me") return response({
                items: [{ key: "iron_pick", name: "Iron Pick", category: "Tool", rarity: "Common", quantity: 1, price: 50 }],
                equippedTools: [], bonuses: [], toolSlots: 1, backpack: { name: "Small Pouch", used: 1, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 },
            });
            if (url === "/api/items/sell" && options?.method === "POST") {
                expect(JSON.parse(options.body!)).toEqual({
                    item: "iron_pick", quantity: 1, expectedPrice: 50, confirmed: true,
                });
                return response({ item: "Iron Pick", quantity: 1, proceeds: 50, unequipped: false });
            }
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        context.window.confirm = vi.fn(() => true);
        await runInContext('loadProfile("me")', context);
        expect(getNode("#profileItems").innerHTML).toContain('data-tool="true"');
        const event = {
            preventDefault: vi.fn(),
            target: { matches: () => true, elements: { quantity: { value: "1", max: "1" } },
                dataset: { item: "iron_pick", name: "Iron Pick", price: "50", tool: "true" }, querySelector: () => ({ disabled: false }) },
        };
        context.saleEvent = event;
        await runInContext("sellProfileItem(saleEvent)", context);
        expect(context.window.confirm).toHaveBeenCalledOnce();
        expect(getNode("#profileSaleStatus").textContent).toContain("Sold 1 × Iron Pick for $50");
    });

    test("invalid quantities and another player's profile cannot submit sales", async () => {
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url === "/api/players/me" || url === "/api/players/other") return response({ id: url.split("/").at(-1), name: "Player" });
            if (url.startsWith("/api/companions/player/")) return response({ companions: [] });
            if (url.startsWith("/api/items/player/")) return response({
                items: [{ key: "iron_ore", name: "Iron Ore", rarity: "Uncommon", quantity: 2, price: 18 }],
                equippedTools: [], bonuses: [], toolSlots: 1, backpack: { name: "Small Pouch", used: 2, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 },
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/players?view=leaderboard"));
        await runInContext('loadProfile("me")', context);
        const event = { preventDefault: vi.fn(), target: { matches: () => true,
            elements: { quantity: { value: "2.5", max: "2" } }, dataset: { item: "iron_ore" } } };
        context.saleEvent = event;
        await runInContext("sellProfileItem(saleEvent)", context);
        expect(getNode("#profileSaleStatus").textContent).toContain("whole number");
        await runInContext('loadProfile("other")', context);
        event.target.elements.quantity.value = "1";
        await runInContext("sellProfileItem(saleEvent)", context);
        expect(fetch.mock.calls.some(call => call[0] === "/api/items/sell")).toBe(false);
    });

    test("prevents duplicate submissions and reports a rejected sale", async () => {
        let resolveSale!: (value: ReturnType<typeof response>) => void;
        const delayedSale = new Promise<ReturnType<typeof response>>(resolve => { resolveSale = resolve; });
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url === "/api/players/me") return response({ id: "me", name: "Me" });
            if (url === "/api/companions/player/me") return response({ companions: [] });
            if (url === "/api/items/player/me") return response({
                items: [{ key: "iron_ore", name: "Iron Ore", rarity: "Uncommon", quantity: 2, price: 18 }],
                equippedTools: [], bonuses: [], toolSlots: 1, backpack: { name: "Small Pouch", used: 2, capacity: 10 },
                lootboxes: { boxes: 0, boosts: 0 },
            });
            if (url === "/api/items/sell") return delayedSale;
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/players?view=leaderboard"));
        await runInContext('loadProfile("me")', context);
        const button = { disabled: false };
        context.saleEvent = { preventDefault: vi.fn(), target: { matches: () => true,
            elements: { quantity: { value: "1", max: "2" } }, dataset: { item: "iron_ore" }, querySelector: () => button } };
        const first = runInContext("sellProfileItem(saleEvent)", context) as Promise<void>;
        expect(button.disabled).toBe(true);
        await runInContext("sellProfileItem(saleEvent)", context);
        expect(fetch.mock.calls.filter(call => call[0] === "/api/items/sell")).toHaveLength(1);
        resolveSale(response({ error: "You only own 0 of that item." }, false, 409));
        await first;
        expect(getNode("#profileSaleStatus").textContent).toContain("You only own 0");
        expect(getNode("#profileSaleStatus").textContent).toContain("Check your inventory");
    });

    test("own profile links to editable tree and reports empty inventory or load failures", async () => {
        let failed = false;
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url === "/api/players/me") return response({ id: "me", name: "Me", balance: 0 });
            if (url === "/api/companions/player/me") return failed
                ? response({}, false, 503) : response({ companions: [] });
            if (url === "/api/items/player/me") return response({ items: [], equippedTools: [], bonuses: [], toolSlots: 1, backpack: { name: "Small Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 } });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/players?view=leaderboard"));
        await runInContext('loadProfile("me")', context);
        expect(getNode("#openSkillTree").href).toBe("/skills");
        expect(getNode("#profileCompanions").innerHTML).toContain("No companions yet");
        failed = true;
        await runInContext('loadProfile("me")', context);
        expect(getNode("#profileCompanions").textContent).toContain("503");
    });

    test("late companion responses cannot overwrite a different profile", async () => {
        let resolveOther!: (value: ReturnType<typeof response>) => void;
        const delayed = new Promise<ReturnType<typeof response>>(resolve => { resolveOther = resolve; });
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players?view=leaderboard") return response([]);
            if (url === "/api/players/other") return response({ id: "other", name: "Other", balance: 0 });
            if (url === "/api/players/me") return response({ id: "me", name: "Me", balance: 0 });
            if (url === "/api/companions/player/other") return delayed;
            if (url === "/api/companions/player/me") return response({ companions: [] });
            if (url === "/api/items/player/other" || url === "/api/items/player/me") return response({
                items: [], equippedTools: [], bonuses: [], toolSlots: 1, backpack: { name: "Small Pouch", used: 0, capacity: 10 }, lootboxes: { boxes: 0, boosts: 0 },
            });
            throw new Error(`Unexpected request: ${url}`);
        });
        const { context, getNode } = createPage(fetch, { id: "me" });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/players?view=leaderboard"));
        const other = runInContext('loadProfile("other")', context) as Promise<void>;
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/companions/player/other", { cache: "no-store" }));
        await runInContext('loadProfile("me")', context);
        resolveOther(response({ companions: [{ key: "mossprout", name: "Mossprout", quantity: 1 }] }));
        await other;
        expect(getNode("#profileName").textContent).toBe("Me");
        expect(getNode("#profileCompanions").innerHTML).toContain("No companions yet");
    });
});
