import { readFileSync, readdirSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

function setup(
    auth: { enabled: boolean; user: { displayName: string } | null; isDeveloper: boolean },
    pathname = "/leaderboard",
    notifications: { id: string; title: string; message: string; link: string; created_at: string; read_at: null }[] = [],
) {
    const attributes = new Map<string, string>();
    const nodes = new Map<string, {
        textContent: string;
        innerHTML: string;
        classList: { add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn>; toggle: ReturnType<typeof vi.fn> };
        setAttribute: ReturnType<typeof vi.fn>;
        removeAttribute: ReturnType<typeof vi.fn>;
        addEventListener: ReturnType<typeof vi.fn>;
        getAttribute: ReturnType<typeof vi.fn>;
        contains: ReturnType<typeof vi.fn>;
        open?: boolean;
    }>();
    const dropdowns = ["#playMenu", "#compendiumMenu", "#marketplaceMenu", "#guideMenu"].map(selector => {
        const dropdown = {
            open: false,
            classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() },
            addEventListener: vi.fn(),
        };
        nodes.set(selector, dropdown as typeof nodes extends Map<string, infer T> ? T : never);
        return dropdown;
    });
    const header = {
        className: "",
        innerHTML: "",
        classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() },
        querySelector(selector: string) {
            if (!nodes.has(selector)) nodes.set(selector, {
                textContent: "", innerHTML: "",
                classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() },
                setAttribute: vi.fn((name: string, value: string) => attributes.set(`${selector}:${name}`, value)),
                removeAttribute: vi.fn((name: string) => attributes.delete(`${selector}:${name}`)),
                addEventListener: vi.fn(),
                getAttribute: vi.fn((name: string) => attributes.get(`${selector}:${name}`) ?? "false"),
                contains: vi.fn(() => false),
            });
            return nodes.get(selector)!;
        },
        querySelectorAll(selector: string) {
            return selector === ".nav-dropdown" ? dropdowns : [];
        },
    };
    const fetch = vi.fn(async (url: string) => ({
        ok: true, json: async () => url === "/api/auth/me" ? auth :
            url === "/api/notifications" ? { notifications, unread: notifications.length, hasMore: false } : {},
    }));
    let documentClick: ((event: { target: { closest: (selector: string) => null } }) => void) | undefined;
    const context = createContext({
        document: {
            querySelector: () => header,
            addEventListener: vi.fn((type: string, callback: typeof documentClick) => {
                if (type === "click") documentClick = callback;
            }),
        },
        window: { ledgerTheme: { toggle: vi.fn(), refresh: vi.fn() }, setInterval: vi.fn() },
        location: { pathname, search: "?view=profile" },
        URLSearchParams, fetch, console,
    });
    runInContext(readFileSync("public/scripts/nav.js", "utf8"), context);
    return { header, nodes, context, fetch, getDocumentClick: () => documentClick };
}

describe("shared navigation", () => {
    test("shows account actions and retains the current page", async () => {
        const { header, nodes, context, fetch } = setup({
            enabled: true, user: { displayName: "Adventurer" }, isDeveloper: true,
        }, "/profile");
        await runInContext("authReady", context);
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/notifications", { cache: "no-store" }));
        expect(fetch).not.toHaveBeenCalledWith("/api/bot-shop/alert", expect.anything());
        expect(header.innerHTML).not.toContain('id="shopRestockAlert"');
        expect(nodes.get("#accountMenu")!.classList.toggle).toHaveBeenCalledWith("hidden", false);
        expect(nodes.get("#logoutForm")!.classList.toggle).toHaveBeenCalledWith("hidden", false);
        expect(nodes.get("#developerTab")!.classList.toggle).toHaveBeenCalledWith("hidden", false);
        expect(nodes.get("#accountName")!.textContent).toBe("Adventurer");
        expect(nodes.get("#accountName")!.setAttribute).toHaveBeenCalledWith("aria-current", "page");
        expect(header.innerHTML).toContain('id="homeTab" class="site-brand" href="/"');
        expect(header.innerHTML).toContain('<img class="brand-emblem" src="/logo.svg?v=2" alt="">');
        expect(header.innerHTML).toContain('id="accountName" class="account-name hidden" href="/profile"');
        expect(header.innerHTML).not.toContain('id="profileTab"');
        expect(header.innerHTML).toContain('action="/auth/logout" method="post"');
        expect(header.innerHTML).toContain('href="/notifications">View all notifications');
        expect(nodes.get("#notificationCenter")!.classList.toggle).toHaveBeenCalledWith("hidden", false);
        await vi.waitFor(() => expect(nodes.get("#notificationPreview")!.innerHTML).toContain("No notifications yet."));
    });

    test("shows a shop restock in the notification center with a read control", async () => {
        const { nodes, context } = setup({
            enabled: true, user: { displayName: "Adventurer" }, isDeveloper: false,
        }, "/profile", [{
            id: "42", title: "Shop restocked", message: "The Bot Shop has a new selection.",
            link: "/store#bot-shop", created_at: "2026-01-01T00:00:00Z", read_at: null,
        }]);
        await runInContext("authReady", context);
        await vi.waitFor(() => expect(nodes.get("#notificationPreview")!.innerHTML).toContain("Shop restocked"));
        expect(nodes.get("#notificationPreview")!.innerHTML).toContain('href="/store#bot-shop"');
        expect(nodes.get("#notificationPreview")!.innerHTML).toContain('data-notification-read="42"');
        expect(nodes.get("#notificationBadge")!.textContent).toBe("1");
    });

    test("leaderboard and profile navigation use separate page links", async () => {
        const { nodes, context } = setup({ enabled: true, user: { displayName: "Adventurer" }, isDeveloper: false });
        await runInContext("authReady", context);
        expect(nodes.get("#leaderboardTab")!.setAttribute).toHaveBeenCalledWith("aria-current", "page");
        expect(nodes.get("#accountName")!.addEventListener).not.toHaveBeenCalledWith("click", expect.anything());
    });

    test("keeps authenticated controls hidden for guests", async () => {
        const { nodes, context, fetch } = setup({ enabled: true, user: null, isDeveloper: false });
        await runInContext("authReady", context);
        expect(nodes.get("#loginLink")!.classList.toggle).toHaveBeenCalledWith("hidden", false);
        expect(nodes.get("#accountMenu")!.classList.toggle).toHaveBeenCalledWith("hidden", true);
        expect(nodes.get("#logoutForm")!.classList.toggle).toHaveBeenCalledWith("hidden", true);
        expect(nodes.get("#developerTab")!.classList.toggle).toHaveBeenCalledWith("hidden", true);
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    test("escapes inbox content and rejects unsafe notification links", async () => {
        const { context } = setup({ enabled: true, user: { displayName: "Adventurer" }, isDeveloper: false });
        await runInContext("authReady", context);
        const result = runInContext(`notificationCards([{ id: "1", title: "<unsafe>", message: "<script>", link: "/profile",
            created_at: "2026-01-01T00:00:00Z", read_at: null }])`, context);
        expect(result).toContain("&lt;unsafe&gt;");
        expect(result).not.toContain("<script>");
        expect(() => runInContext(`notificationCards([{ link: "/\\n/evil.example" }])`, context)).toThrow();
    });

    test.each(["/credits", "/credits.html"])("shows Credits to guests and marks it current on %s", async pathname => {
        const { header, nodes, context } = setup({ enabled: true, user: null, isDeveloper: false }, pathname);
        await runInContext("authReady", context);
        expect(header.innerHTML).toContain('id="creditsTab" class="nav-link" href="/credits"');
        expect(nodes.get("#creditsTab")!.setAttribute).toHaveBeenCalledWith("aria-current", "page");
    });

    test.each(["/admin", "/admin/123"])("marks Admin current on %s", async pathname => {
        const { header, nodes, context } = setup({ enabled: true, user: { displayName: "Adventurer" }, isDeveloper: false }, pathname);
        await runInContext("authReady", context);
        expect(header.innerHTML).toContain('id="adminTab" class="account-menu-link" href="/admin"');
        expect(nodes.get("#adminTab")!.setAttribute).toHaveBeenCalledWith("aria-current", "page");
    });

    test.each(["/compendium", "/companions", "/companion", "/items", "/item"])(
        "marks the compendium as current on %s",
        async pathname => {
            const { nodes, context } = setup({ enabled: true, user: null, isDeveloper: false }, pathname);
            await runInContext("authReady", context);
            expect(nodes.get("#compendiumTab")!.setAttribute).toHaveBeenCalledWith("aria-current", "page");
        },
    );

    test("uses five primary destinations and keeps account actions in one menu", () => {
        const { header, nodes } = setup({ enabled: true, user: null, isDeveloper: false });
        expect(header.innerHTML).toContain('id="playMenuSummary"');
        expect(header.innerHTML).toContain('id="compendiumMenuSummary"');
        expect(header.innerHTML).toContain('id="marketplaceMenuSummary"');
        expect(header.innerHTML).toContain('id="leaderboardTab"');
        expect(header.innerHTML).toContain('id="guideMenuSummary"');
        expect(header.innerHTML).toContain('id="accountMenuToggle"');
        expect(header.innerHTML).toContain('href="/profile?tab=settings"');
        expect(header.innerHTML).toContain('id="skillsTab" class="account-menu-link" href="/skills"');
        expect(header.innerHTML).not.toContain('id="skillsTab" class="nav-link"');
        expect(nodes.get("#accountMenuToggle")!.addEventListener).toHaveBeenCalledWith("click", expect.anything());
    });

    test("skill tree belongs to the account menu and is marked current", async () => {
        const { nodes, context } = setup({ enabled: true, user: { displayName: "Adventurer" }, isDeveloper: false }, "/skills");
        await runInContext("authReady", context);
        expect(nodes.get("#skillsTab")!.setAttribute).toHaveBeenCalledWith("aria-current", "page");
        expect(nodes.get("#compendiumMenuSummary")!.removeAttribute).toHaveBeenCalledWith("aria-current");
    });

    test("primary navigation does not clip dropdown panels in a scroll container", () => {
        const css = readFileSync("public/styles/main.css", "utf8");
        const accountNav = [...css.matchAll(/\.account-nav\s*\{([\s\S]*?)\}/g)]
            .map(match => match[1])
            .find(block => block.includes("grid-area: navigation"));
        expect(accountNav).toContain("overflow: visible");
        expect(accountNav).not.toContain("overflow-x");
    });

    test("account and primary menus open and close independently", () => {
        const { nodes } = setup({ enabled: true, user: { displayName: "Adventurer" }, isDeveloper: false });
        const toggle = nodes.get("#accountMenuToggle")!;
        const click = toggle.addEventListener.mock.calls.find(([type]: [string]) => type === "click")![1];
        click({ stopPropagation: vi.fn() });
        expect(nodes.get("#accountMenuPanel")!.classList.toggle).toHaveBeenLastCalledWith("hidden", false);
        expect(toggle.setAttribute).toHaveBeenLastCalledWith("aria-expanded", "true");
        click({ stopPropagation: vi.fn() });
        expect(nodes.get("#accountMenuPanel")!.classList.toggle).toHaveBeenLastCalledWith("hidden", true);
        expect(toggle.setAttribute).toHaveBeenLastCalledWith("aria-expanded", "false");
        for (const dropdown of ["#playMenu", "#compendiumMenu", "#marketplaceMenu", "#guideMenu"]) {
            expect(nodes.get(dropdown)!.addEventListener).toHaveBeenCalledWith("toggle", expect.anything());
        }
        expect(nodes.get("#mobileMenuToggle")!.addEventListener).toHaveBeenCalledWith("click", expect.anything());
    });

    test("account menu hidden state is explicit and outside clicks close it", () => {
        const css = readFileSync("public/styles/main.css", "utf8");
        expect(css).toMatch(/\.account-menu-panel\.hidden\s*\{\s*display:\s*none;/);
        const { nodes, getDocumentClick } = setup({ enabled: true, user: { displayName: "Adventurer" }, isDeveloper: false });
        getDocumentClick()?.({ target: { closest: () => null } });
        expect(nodes.get("#accountMenuPanel")!.classList.add).toHaveBeenCalledWith("hidden");
        expect(nodes.get("#accountMenuToggle")!.setAttribute).toHaveBeenCalledWith("aria-expanded", "false");
    });

    test("theme control has no persistent menu highlight", () => {
        const css = readFileSync("public/styles/main.css", "utf8");
        expect(css).toMatch(/\.account-menu-panel \.theme-toggle:not\(:hover\):not\(:focus-visible\)\s*\{[^}]*background:\s*transparent;/);
    });

    test("every page uses the shared logo as its favicon", () => {
        for (const directory of ["public", "private"]) {
            for (const file of readdirSync(directory).filter(name => name.endsWith(".html"))) {
                expect(readFileSync(`${directory}/${file}`, "utf8"))
                    .toContain('<link rel="icon" type="image/svg+xml" href="/logo.svg?v=2">');
            }
        }
    });
});
