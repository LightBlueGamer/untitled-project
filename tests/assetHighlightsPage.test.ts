import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, test, vi } from "vitest";

class Element {
    className = "";
    textContent = "";
    href = "";
    children: Element[] = [];
    attributes: Record<string, string> = {};
    append(...children: Element[]) { this.children.push(...children); }
    replaceChildren(...children: Element[]) { this.children = children; }
    setAttribute(name: string, value: string) { this.attributes[name] = value; }
}

test("ownership bubbles show safe profile links, quantities and empty states", async () => {
    const fetch = vi.fn().mockResolvedValue({
        ok: true, json: async () => ({
            recent: { id: "123", name: "<Player>", acquiredAt: "2026-01-01T00:00:00.000Z" },
            top: { id: "456", name: "Collector", quantity: "12345" },
        }),
    });
    const container = new Element();
    const context = createContext({ window: {}, document: { createElement: () => new Element() }, fetch, console, container });
    runInContext(readFileSync("public/scripts/asset-highlights.js", "utf8"), context);
    await runInContext("window.loadAssetHighlights(container, 'item', 'wild_berries')", context);
    expect(fetch).toHaveBeenCalledWith("/api/items/wild_berries/highlights", { cache: "no-store" });
    expect(container.children.map(card => card.children[0].textContent)).toEqual(["Recently acquired", "Most owned"]);
    expect(container.children[0].children[1].href).toBe("/profile?id=123");
    expect(container.children[0].children[1].children[1].textContent).toBe("<Player>");
    expect(container.children[1].children[2].textContent).toBe("12,345 owned");

    fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ recent: null, top: null }) });
    await runInContext("window.loadAssetHighlights(container, 'companion', 'mossprout~gold')", context);
    expect(fetch).toHaveBeenLastCalledWith("/api/companions/wiki/mossprout~gold/highlights", { cache: "no-store" });
    expect(container.children.map(card => card.children[1].textContent)).toEqual(["No acquisitions recorded yet.", "No owners yet."]);
});

test("an older variant response cannot overwrite the latest highlights", async () => {
    let finishFirst!: (value: unknown) => void;
    const fetch = vi.fn()
        .mockReturnValueOnce(new Promise(resolve => { finishFirst = resolve; }))
        .mockResolvedValueOnce({ ok: true, json: async () => ({ recent: null, top: { id: "2", name: "Latest", quantity: "2" } }) });
    const container = new Element();
    const context = createContext({ window: {}, document: { createElement: () => new Element() }, fetch, console, container });
    runInContext(readFileSync("public/scripts/asset-highlights.js", "utf8"), context);
    const first = runInContext("window.loadAssetHighlights(container, 'companion', 'first')", context);
    await runInContext("window.loadAssetHighlights(container, 'companion', 'second')", context);
    finishFirst({ ok: true, json: async () => ({ recent: null, top: { id: "1", name: "Old", quantity: "1" } }) });
    await first;
    expect(container.children[1].children[1].children[1].textContent).toBe("Latest");
});
