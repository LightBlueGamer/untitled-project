import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

class Element {
    textContent = "";
    value = "";
    className = "";
    href = "";
    src = "";
    alt = "";
    children: Element[] = [];
    dataset: Record<string, string> = {};
    attributes: Record<string, string> = {};
    listeners: Record<string, () => void> = {};
    arrow = { textContent: "" };
    header = { setAttribute: vi.fn(), removeAttribute: vi.fn() };
    classList = { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() };
    appendChild(child: Element) { this.children.push(child); }
    prepend(child: Element) { this.children.unshift(child); }
    append(...children: Element[]) { this.children.push(...children); }
    replaceChildren(...children: Element[]) { this.children = children; }
    addEventListener(event: string, handler: () => void) { this.listeners[event] = handler; }
    querySelector() { return this.arrow; }
    closest() { return this.header; }
}

describe("companion circulation page", () => {
    test("compendium sections link to separate companion and item catalogs", () => {
        const companions = readFileSync("public/companions.html", "utf8");
        const items = readFileSync("public/items.html", "utf8");
        expect(companions).toContain('href="/compendium" aria-current="page"');
        expect(companions).toContain('href="/items"');
        expect(items).toContain('href="/compendium"');
        expect(items).toContain('href="/items" aria-current="page"');
        expect(companions).toContain('id="companionBody"');
        expect(items).toContain('id="itemBody"');
    });

    test("detailed overview defaults off when logged out and rejects invalid settings", async () => {
        const fetch = vi.fn()
            .mockResolvedValueOnce({ status: 401, ok: false })
            .mockResolvedValueOnce({ status: 200, ok: true, json: async () => ({ detailedOverview: "true" }) });
        const context = createContext({ fetch, window: {} });
        runInContext(readFileSync("public/scripts/detailed-overview.js", "utf8"), context);
        expect(await runInContext("window.detailedOverviewEnabled()", context)).toBe(false);
        await expect(runInContext("window.detailedOverviewEnabled()", context)).rejects.toThrow("Invalid detailed overview setting");
    });

    test("sorts by rarity, name, chance and exact counts, renders safe links and retries", async () => {
        const status = new Element(), body = new Element(), retry = new Element();
        const buttons = ["name", "rarity", "odds", "quantity"].map(key => {
            const button = new Element();
            button.dataset.sort = key;
            return button;
        });
        const search = new Element();
        const nodes: Record<string, Element> = {
            companionStatus: status, companionBody: body, companionRetry: retry, companionSearch: search,
        };
        const fetch = vi.fn()
            .mockResolvedValueOnce({ ok: false, status: 503 })
            .mockResolvedValueOnce({ ok: true, json: async () => ({ companions: [
                { name: "Mossprout", key: "mossprout", rarity: "Common", quantity: "9007199254740993", odds: 123.6 },
                { name: "Auroragon", key: "auroragon", rarity: "Eternal", quantity: "9007199254740992", odds: 6000.4, imageUrl: "/api/companions/image/auroragon", thumbnailUrl: "/api/companions/thumbnail/auroragon" },
                { name: null, key: "old", rarity: null, quantity: "0", odds: null },
            ] }) });
        const context = createContext({
            fetch,
            document: {
                querySelector: (selector: string) => nodes[selector.slice(1)],
                querySelectorAll: () => buttons,
                createElement: () => new Element(),
            },
        });
        runInContext(readFileSync("public/scripts/companions.js", "utf8"), context);
        await vi.waitFor(() => expect(status.textContent).toContain("503"));
        expect(retry.classList.remove).toHaveBeenCalledWith("hidden");
        await runInContext("loadCompanionCirculation()", context);
        expect(status.textContent).toBe("3 companion species");
        expect(body.children.map(row => row.className)).toEqual(["rarity-eternal", "rarity-common", "rarity-retired"]);
        expect(body.children[0].children[0].children[0].href).toBe("/companion?key=auroragon");
        const image = body.children[0].children[0].children[0].children[0];
        expect(image.src).toBe("/api/companions/thumbnail/auroragon");
        image.listeners.error();
        expect(image.src).toBe("/api/companions/image/auroragon");
        expect(body.children[0].children[2].textContent).toBe("1 in 6,000");
        expect(body.children[2].children[0].textContent).toBe("old (retired)");
        expect(body.children[2].children[2].textContent).toBe("—");
        buttons[0].listeners.click();
        expect(body.children[0].children[0].children[0].textContent).toBe("Auroragon");
        buttons[2].listeners.click();
        expect(body.children[0].children[0].children[0].textContent).toBe("Auroragon");
        expect(buttons[2].header.setAttribute).toHaveBeenLastCalledWith("aria-sort", "descending");
        buttons[2].listeners.click();
        expect(body.children[0].children[0].children[0].textContent).toBe("Mossprout");
        expect(body.children[0].children[2].textContent).toBe("1 in 124");
        expect(body.children[2].children[0].textContent).toBe("old (retired)");
        expect(buttons[2].header.setAttribute).toHaveBeenLastCalledWith("aria-sort", "ascending");
        buttons[3].listeners.click();
        expect(body.children[0].children[0].children[0].textContent).toBe("Mossprout");
        expect(body.children[0].children[3].textContent).toBe(BigInt("9007199254740993").toLocaleString());
        expect(buttons[3].header.setAttribute).toHaveBeenLastCalledWith("aria-sort", "descending");
        buttons[3].listeners.click();
        expect(body.children[0].children[0].textContent).toBe("old (retired)");
        search.value = "ETERNAL";
        search.listeners.input();
        expect(body.children).toHaveLength(1);
        expect(body.children[0].children[0].children[0].textContent).toBe("Auroragon");
        expect(status.textContent).toBe("1 of 3 companion species");
        search.value = "OLD";
        search.listeners.input();
        expect(body.children[0].children[0].textContent).toBe("old (retired)");
        search.value = "moss";
        search.listeners.input();
        expect(body.children[0].children[0].children[0].textContent).toBe("Mossprout");
        search.value = "does-not-exist";
        search.listeners.input();
        expect(body.children).toHaveLength(0);
        expect(status.textContent).toBe("No companions match your search.");
    });

    test("wiki displays stats and small nonzero odds and reports errors", async () => {
        const names = ["wikiStatus", "wikiDetails", "wikiRetry", "wikiName", "wikiRarity", "wikiLore", "wikiAbilityDescription", "wikiCount", "wikiWeight", "wikiChance", "wikiStats", "wikiRawSection", "wikiRawDetails", "wikiBonusDetails", "wikiSettingStatus", "wikiVariant", "wikiImage"];
        const nodes = Object.fromEntries(names.map(name => [name, new Element()]));
        const fetch = vi.fn()
            .mockResolvedValueOnce({ ok: false, status: 404 })
            .mockResolvedValueOnce({ ok: true, json: async () => ({
                name: "Auroragon", rarity: "Eternal", description: "A dragon", imageUrl: "/api/companions/image/auroragon",
                maleImageUrl: "/api/companions/image/auroragon?gender=M",
                quantity: "2", weight: 0.196078431372549, percentage: 0.000000000034,
                stats: { HP: 120, DMG: 70, DEF: 60, SPD: 55, CRIT: 18 },
                variants: [{ key: "auroragon", name: "Normal", multiplier: 1, denominator: null }, { key: "auroragon~silver", name: "Silver", multiplier: 1.1, denominator: 1000 }],
            }) });
        const context = createContext({
            fetch, URLSearchParams, location: { search: "?key=auroragon" }, window: { detailedOverviewEnabled: vi.fn().mockResolvedValue(false), addEventListener: vi.fn() },
            document: { querySelector: (selector: string) => nodes[selector.slice(1)], createElement: () => new Element() },
        });
        runInContext(readFileSync("public/scripts/companion-wiki.js", "utf8"), context);
        await vi.waitFor(() => expect(nodes.wikiStatus.textContent).toContain("not found"));
        await runInContext("loadCompanionWiki()", context);
        expect(nodes.wikiName.textContent).toBe("Auroragon");
        expect(nodes.wikiImage.children).toHaveLength(3);
        expect(nodes.wikiImage.children[0].children[1]).toMatchObject({ src: "/api/companions/image/auroragon?gender=M", alt: "Auroragon · Male" });
        expect(nodes.wikiImage.children[1].children[1].src).toBe("/api/companions/image/auroragon");
        expect(nodes.wikiImage.children[2].children[1].textContent).toBe("Artwork not available.");
        expect(nodes.wikiDetails.className).toBe("rarity-eternal");
        expect(nodes.wikiStats.children).toHaveLength(5);
        expect(nodes.wikiVariant.children[1].value).toBe("auroragon~silver");
        expect(nodes.wikiVariant.children[1].textContent).toBe("Silver · 1.1×");
        expect(nodes.wikiWeight.textContent).toBe("0.19607843");
        expect(nodes.wikiChance.textContent).toBe("1 in 2,941,176,470,588");
        expect(runInContext("formatOneIn(25)", context)).toBe("1 in 4");
        expect(runInContext("formatOneIn(100)", context)).toBe("1 in 1");
        expect(runInContext("formatOneIn(0)", context)).toBe("Cannot appear");
        expect(() => runInContext("formatOneIn(-1)", context)).toThrow("Invalid encounter probability");
    });

    test("variant selector updates all artwork, stats and browser history", async () => {
        const names = ["wikiStatus", "wikiDetails", "wikiRetry", "wikiName", "wikiRarity", "wikiLore", "wikiAbilityDescription", "wikiCount", "wikiWeight", "wikiChance", "wikiStats", "wikiRawSection", "wikiRawDetails", "wikiBonusDetails", "wikiSettingStatus", "wikiVariant", "wikiImage"];
        const nodes = Object.fromEntries(names.map(name => [name, new Element()]));
        const location = { search: "?key=dewkip" };
        const history = { pushState: vi.fn((_state, _title, url: string) => { location.search = url; }) };
        let popstate = () => {};
        const fetch = vi.fn(async (url: string) => {
            const silver = url.includes("~silver");
            const key = silver ? "dewkip~silver" : "dewkip";
            return { ok: true, json: async () => ({
                name: silver ? "Silver Dewkip" : "Dewkip", rarity: "Rare", description: "", quantity: "1",
                weight: 1, percentage: silver ? 0.1 : 10, stats: { HP: silver ? 11 : 10 },
                imageUrl: `/image/${key}`, maleImageUrl: `/image/${key}?gender=M`, pregnantImageUrl: `/image/${key}?pregnant`,
                variants: [{ key: "dewkip", name: "Normal", multiplier: 1, denominator: null },
                    { key: "dewkip~silver", name: "Silver", multiplier: 1.1, denominator: 1000 }],
            }) };
        });
        const context = createContext({
            fetch, URLSearchParams, location, history,
            window: { detailedOverviewEnabled: vi.fn().mockResolvedValue(false),
                addEventListener: (_event: string, handler: () => void) => { popstate = handler; } },
            document: { querySelector: (selector: string) => nodes[selector.slice(1)], createElement: () => new Element() },
        });
        runInContext(readFileSync("public/scripts/companion-wiki.js", "utf8"), context);
        await vi.waitFor(() => expect(nodes.wikiImage.children).toHaveLength(3));
        expect(nodes.wikiImage.children[0].children[1].src).toBe("/image/dewkip?gender=M");
        expect(nodes.wikiImage.children[1].children[1].src).toBe("/image/dewkip");
        expect(nodes.wikiImage.children[2].children[1].src).toBe("/image/dewkip?pregnant");
        nodes.wikiVariant.value = "dewkip~silver";
        runInContext('document.querySelector("#wikiVariant").listeners.change({target: document.querySelector("#wikiVariant")})', context);
        await vi.waitFor(() => expect(nodes.wikiName.textContent).toBe("Silver Dewkip"));
        expect(nodes.wikiImage.children[0].children[1].src).toBe("/image/dewkip~silver?gender=M");
        expect(nodes.wikiImage.children[1].children[1].src).toBe("/image/dewkip~silver");
        expect(nodes.wikiImage.children[2].children[1].src).toBe("/image/dewkip~silver?pregnant");
        expect(nodes.wikiStats.children[0].children[1].textContent).toBe(11);
        expect(location.search).not.toContain("gender=");
        location.search = "?key=dewkip&gender=F";
        popstate();
        await vi.waitFor(() => expect(nodes.wikiName.textContent).toBe("Dewkip"));
        expect(nodes.wikiImage.children).toHaveLength(3);
    });

    test("shows styled companion calculations and bonus only when enabled and reports preference errors", async () => {
        const names = ["wikiStatus", "wikiDetails", "wikiRetry", "wikiName", "wikiRarity", "wikiLore", "wikiAbilityDescription", "wikiCount", "wikiWeight", "wikiChance", "wikiStats", "wikiRawSection", "wikiRawDetails", "wikiBonusDetails", "wikiSettingStatus", "wikiVariant", "wikiImage"];
        const nodes = Object.fromEntries(names.map(name => [name, new Element()]));
        const fetch = vi.fn(async (url: string) => {
            if (url === "/api/players/me/settings") return { ok: true, status: 200, json: async () => ({ detailedOverview: true }) };
            return { ok: true, status: 200, json: async () => ({
                name: "Mossprout", rarity: "Common", description: "", quantity: "100", weight: 250,
                percentage: 25, stats: {}, variants: [], rawDetails: {
                    key: "mossprout", baseWeight: 100, rarityWeight: 55, rarityIndividualTotal: 500,
                    circulationDivisor: 2, adjustedWeight: 250, totalWeight: 1000, probabilityPercent: 0.000000000034,
                    bonus: { type: "experienceMultiplier", multiplier: 1.05 },
                },
            }) };
        });
        const context = createContext({
            fetch, URLSearchParams, location: { search: "?key=mossprout" }, console, window: { addEventListener: vi.fn() },
            document: { querySelector: (selector: string) => nodes[selector.slice(1)], createElement: () => new Element() },
        });
        runInContext(readFileSync("public/scripts/detailed-overview.js", "utf8"), context);
        runInContext(readFileSync("public/scripts/companion-wiki.js", "utf8"), context);
        await vi.waitFor(() => expect(nodes.wikiRawDetails.children).toHaveLength(8));
        const values = Object.fromEntries(nodes.wikiRawDetails.children.map(row => [row.children[0].textContent, row.children[1].textContent]));
        expect(values).toMatchObject({
            "Companion ID": "mossprout", "Base weight": "100", "Rarity selection weight": "55",
            "Adjusted individual total for rarity": "500", "Circulation divisor": "2", "Adjusted weight": "250",
            "Total selection weight": "1,000", "Chance when a companion appears": "0.000000000034%",
        });
        expect(nodes.wikiBonusDetails.children[0].children.map(child => child.textContent)).toEqual(["XP multiplier", "1.05×"]);
        expect(runInContext('companionBonusDetail({ type: "skillPointsFlat", amount: 2 })', context)).toEqual(["Skill points added per level", "+2"]);
        expect(runInContext('companionBonusDetail({ type: "rareEncounterWeightMultiplier", multiplier: 1.5 })', context))
            .toEqual(["Rare-or-higher encounter weight multiplier", "1.5×"]);
        expect(nodes.wikiRawSection.classList.remove).toHaveBeenCalledWith("hidden");
        expect(fetch).toHaveBeenCalledWith("/api/companions/wiki/mossprout?details=1", { cache: "no-store" });
        fetch.mockImplementationOnce(async () => ({ ok: false, status: 503, json: async () => ({}) }));
        context.console = { error: vi.fn() };
        await runInContext("loadCompanionWiki()", context);
        expect(nodes.wikiSettingStatus.textContent).toContain("Could not load");
        expect(nodes.wikiRawSection.classList.add).toHaveBeenCalledWith("hidden");
        expect(fetch).toHaveBeenCalledWith("/api/companions/wiki/mossprout", { cache: "no-store" });
    });
});
