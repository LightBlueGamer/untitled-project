import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

const script = readFileSync("public/scripts/theme.js", "utf8");

function createTheme(saved: string | null = null, savedPalette: string | null = null) {
    const root = { dataset: { theme: "", palette: "" } };
    const button = { textContent: "", setAttribute: vi.fn() };
    const icon = { setAttribute: vi.fn() };
    const logo = { setAttribute: vi.fn() };
    const select = { value: "", addEventListener: vi.fn() };
    const status = { textContent: "" };
    const frame = { contentWindow: { postMessage: vi.fn() } };
    const listeners = new Map<string, (event: { key?: string | null; newValue?: string | null; origin?: string; source?: object; data?: object }) => void>();
    const documentListeners = new Map<string, () => void>();
    const storage = { getItem: vi.fn((key: string) => key === "ledger-theme" ? saved : savedPalette), setItem: vi.fn() };
    const parent = {};
    const window = { addEventListener: (type: string, callback: typeof listeners extends Map<string, infer T> ? T : never) => listeners.set(type, callback), parent };
    const nodes: Record<string, object> = {
        "#themeToggle": button, 'link[rel="icon"]': icon, ".brand-emblem": logo,
        "#themePalette": select, "#themePaletteStatus": status,
    };
    const context = createContext({
        document: {
            documentElement: root, querySelector: (selector: string) => nodes[selector] ?? null, querySelectorAll: () => [frame],
            addEventListener: (type: string, callback: () => void) => documentListeners.set(type, callback),
        },
        window, location: { origin: "https://ledger.example" }, localStorage: storage, console,
    });
    runInContext(script, context);
    documentListeners.get("DOMContentLoaded")?.();
    return { root, button, icon, logo, select, status, frame, listeners, storage, parent, context };
}

describe("website theme", () => {
    test("defaults to dark and persists the toggle, including embedded frames", () => {
        const { root, button, frame, storage, context } = createTheme();
        expect(root.dataset.theme).toBe("dark");
        runInContext("window.ledgerTheme.toggle()", context);
        expect(root.dataset.theme).toBe("light");
        expect(button.textContent).toBe("☾ Dark");
        expect(button.setAttribute).toHaveBeenLastCalledWith("aria-label", "Switch to dark theme");
        expect(storage.setItem).toHaveBeenCalledWith("ledger-theme", "light");
        expect(frame.contentWindow.postMessage).toHaveBeenCalledWith(
            { type: "ledger-theme", theme: "light" }, "https://ledger.example",
        );
        runInContext("window.ledgerTheme.toggle()", context);
        expect(root.dataset.theme).toBe("dark");
    });

    test("restores and synchronizes the theme without trusting unrelated messages", () => {
        const { root, listeners, parent } = createTheme("light");
        expect(root.dataset.theme).toBe("light");
        listeners.get("storage")?.({ key: "ledger-theme", newValue: "dark" });
        expect(root.dataset.theme).toBe("dark");
        listeners.get("message")?.({ origin: "https://other.example", source: parent, data: { type: "ledger-theme", theme: "light" } });
        expect(root.dataset.theme).toBe("dark");
        listeners.get("message")?.({ origin: "https://ledger.example", source: parent, data: { type: "ledger-theme", theme: "light" } });
        expect(root.dataset.theme).toBe("light");
        listeners.get("storage")?.({ key: null, newValue: null });
        expect(root.dataset.theme).toBe("dark");
    });

    test("loads the theme before the stylesheet on every page", () => {
        const pages = ["index", "leaderboard", "profile", "skills", "companions", "companion", "items", "item", "casino", "wiki"]
            .map(name => `public/${name}.html`).concat("private/developer.html");
        for (const page of pages) {
            const html = readFileSync(page, "utf8");
            expect(html.indexOf('src="/scripts/theme.js"')).toBeGreaterThan(-1);
            expect(html.indexOf('src="/scripts/theme.js"')).toBeLessThan(html.indexOf('href="/styles/main.css"'));
        }
    });

    test("keeps the active theme usable if browser storage is unavailable", () => {
        const { root, context } = createTheme();
        context.localStorage.setItem.mockImplementation(() => { throw new Error("storage blocked"); });
        context.console = { warn: vi.fn() };
        runInContext("window.ledgerTheme.toggle()", context);
        expect(root.dataset.theme).toBe("light");
        expect(context.console.warn).toHaveBeenCalledOnce();
    });

    test("restores and switches the palette independently of light and dark", () => {
        const { root, icon, logo, select, frame, storage, context } = createTheme("light", "legacy");
        expect(root.dataset).toEqual({ theme: "light", palette: "legacy" });
        expect(select.value).toBe("legacy");
        expect(icon.setAttribute).toHaveBeenLastCalledWith("href", "/logo-legacy.svg");
        expect(logo.setAttribute).toHaveBeenLastCalledWith("src", "/logo-legacy.svg");
        select.value = "blue";
        select.addEventListener.mock.calls.find(([event]: [string]) => event === "change")![1]();
        expect(root.dataset).toEqual({ theme: "light", palette: "blue" });
        expect(storage.setItem).toHaveBeenLastCalledWith("ledger-palette", "blue");
        expect(frame.contentWindow.postMessage).toHaveBeenLastCalledWith(
            { type: "ledger-palette", palette: "blue" }, "https://ledger.example",
        );
        expect(icon.setAttribute).toHaveBeenLastCalledWith("href", "/logo.svg?v=2");
        runInContext("window.ledgerTheme.toggle()", context);
        expect(root.dataset).toEqual({ theme: "dark", palette: "blue" });
        expect(createTheme("dark", "legacy").root.dataset.palette).toBe("legacy");
        expect(createTheme("dark", "invalid").root.dataset.palette).toBe("blue");
    });

    test("synchronizes palette changes across tabs and trusted embedded frames", () => {
        const { root, listeners, parent, select } = createTheme();
        listeners.get("storage")?.({ key: "ledger-palette", newValue: "legacy" });
        expect(root.dataset.palette).toBe("legacy");
        expect(select.value).toBe("legacy");
        listeners.get("message")?.({ origin: "https://other.example", source: parent, data: { type: "ledger-palette", palette: "blue" } });
        expect(root.dataset.palette).toBe("legacy");
        listeners.get("message")?.({ origin: "https://ledger.example", source: parent, data: { type: "ledger-palette", palette: "blue" } });
        expect(root.dataset.palette).toBe("blue");
        listeners.get("storage")?.({ key: null, newValue: null });
        expect(root.dataset.palette).toBe("blue");
    });

    test("reports when a palette choice cannot be saved", () => {
        const { root, select, status, context } = createTheme();
        context.localStorage.setItem.mockImplementation(() => { throw new Error("storage blocked"); });
        context.console = { warn: vi.fn() };
        select.value = "legacy";
        select.addEventListener.mock.calls.find(([event]: [string]) => event === "change")![1]();
        expect(root.dataset.palette).toBe("legacy");
        expect(status.textContent).toContain("Could not save");
        expect(context.console.warn).toHaveBeenCalledOnce();
    });
});
