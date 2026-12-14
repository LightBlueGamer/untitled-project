import { readFileSync, readdirSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

function setup(auth: { enabled: boolean; user: { displayName: string } | null; isDeveloper: boolean }, pathname = "/leaderboard") {
    const nodes = new Map<string, {
        textContent: string;
        innerHTML: string;
        classList: { add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn>; toggle: ReturnType<typeof vi.fn> };
        setAttribute: ReturnType<typeof vi.fn>;
        removeAttribute: ReturnType<typeof vi.fn>;
        addEventListener: ReturnType<typeof vi.fn>;
        getAttribute: ReturnType<typeof vi.fn>;
        contains: ReturnType<typeof vi.fn>;
    }>();
    const header = {
        className: "",
        innerHTML: "",
        querySelector(selector: string) {
            if (!nodes.has(selector)) nodes.set(selector, {
                textContent: "", innerHTML: "",
                classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() },
                setAttribute: vi.fn(), removeAttribute: vi.fn(), addEventListener: vi.fn(),
                getAttribute: vi.fn(() => "false"), contains: vi.fn(() => false),
            });
            return nodes.get(selector)!;
        },
    };
    const fetch = vi.fn(async (url: string) => ({
        ok: true, json: async () => url === "/api/auth/me" ? auth :
            url === "/api/notifications" ? { notifications: [], unread: 0, hasMore: false } : { generation: "1", unread: true },
    }));
    const context = createContext({
        document: { querySelector: () => header, addEventListener: vi.fn() },
        window: { ledgerTheme: { toggle: vi.fn(), refresh: vi.fn() }, setInterval: vi.fn() },
        location: { pathname, search: "?view=profile" },
        URLSearchParams, fetch, console,
    });
    runInContext(readFileSync("public/scripts/nav.js", "utf8"), context);
    return { header, nodes, context, fetch };
}

describe("shared navigation", () => {
    test("shows account actions and retains the current page and shop alert", async () => {
        const { header, nodes, context, fetch } = setup({
            enabled: true, user: { displayName: "Adventurer" }, isDeveloper: true,
        }, "/profile");
        await runInContext("authReady", context);
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/bot-shop/alert", { cache: "no-store" }));
        await vi.waitFor(() => expect(nodes.get("#shopRestockAlert")!.classList.toggle).toHaveBeenCalledWith("hidden", false));
        expect(nodes.get("#loggedInNav")!.classList.toggle).toHaveBeenCalledWith("hidden", false);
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
        expect(nodes.get("#loggedInNav")!.classList.toggle).toHaveBeenCalledWith("hidden", true);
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
        expect(header.innerHTML).toContain('id="adminTab" class="nav-link" href="/admin"');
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

    test("every page uses the shared logo as its favicon", () => {
        for (const directory of ["public", "private"]) {
            for (const file of readdirSync(directory).filter(name => name.endsWith(".html"))) {
                expect(readFileSync(`${directory}/${file}`, "utf8"))
                    .toContain('<link rel="icon" type="image/svg+xml" href="/logo.svg?v=2">');
            }
        }
    });
});
