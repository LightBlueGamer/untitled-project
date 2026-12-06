import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

class Element {
    textContent = "";
    value = "";
    className = "";
    href = "";
    dataset: Record<string, string> = {};
    children: Element[] = [];
    attributes: Record<string, string> = {};
    listeners: Record<string, () => void> = {};
    arrow = { textContent: "" };
    header = { setAttribute: vi.fn(), removeAttribute: vi.fn() };
    classList = { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() };
    appendChild(child: Element) { this.children.push(child); }
    append(...children: Element[]) { this.children.push(...children); }
    add(option: Element) { this.children.push(option); }
    replaceChildren(...children: Element[]) { this.children = children; }
    addEventListener(event: string, handler: () => void) { this.listeners[event] = handler; }
    querySelector() { return this.arrow; }
    closest() { return this.header; }
}

describe("item pages", () => {
    test("catalog supports search, category filtering, sorting and detail links", async () => {
        const names = ["itemStatus", "itemBody", "itemRetry", "itemSearch", "itemCategory"];
        const nodes = Object.fromEntries(names.map(name => [name, new Element()]));
        const buttons = ["name", "category", "rarity", "price", "odds", "circulation", "source"].map(key => {
            const button = new Element();
            button.dataset.sort = key;
            return button;
        });
        const fetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                categories: ["Material", "Tool"],
                items: [
                    { key: "iron_ore", name: "Iron Ore", category: "Material", rarity: "Uncommon", price: 18, odds: 123.4, circulation: "450", canScavenge: true, source: "Scavengable" },
                    { key: "iron_pick", name: "Iron Pick", category: "Tool", rarity: "Rare", price: 100, odds: null, circulation: "2", canScavenge: false, source: "Crafted" },
                    { key: "small_pouch", name: "Small Pouch", category: "Backpack", rarity: "Common", price: 0, odds: null, circulation: null, source: "Starter" },
                ],
            }),
        });
        const context = createContext({
            fetch,
            document: {
                querySelector: (selector: string) => nodes[selector.slice(1)],
                querySelectorAll: () => buttons,
                createElement: () => new Element(),
            },
        });
        runInContext(readFileSync("public/scripts/items.js", "utf8"), context);
        await vi.waitFor(() => expect(nodes.itemBody.children).toHaveLength(3));
        expect(nodes.itemStatus.textContent).toBe("3 of 3 items");
        expect(nodes.itemBody.children[0].children[0].children[0].href).toBe("/item?key=iron_pick");
        expect(nodes.itemBody.children[0].children[5].textContent).toBe("2");
        expect(nodes.itemBody.children[0].children[4].textContent).toBe("—");
        expect(nodes.itemBody.children[2].children[6].textContent).toBe("Starter");
        expect(nodes.itemBody.children[2].children[5].textContent).toBe("Not tracked");
        buttons[5].listeners.click();
        expect(nodes.itemBody.children[0].children[0].children[0].textContent).toBe("Iron Ore");
        expect(nodes.itemBody.children[0].children[4].textContent).toBe("1 in 123");
        buttons[5].listeners.click();
        expect(nodes.itemBody.children[2].children[5].textContent).toBe("Not tracked");
        nodes.itemSearch.value = "iron ore";
        nodes.itemSearch.listeners.input();
        expect(nodes.itemBody.children).toHaveLength(1);
        expect(nodes.itemStatus.textContent).toBe("1 of 3 items");
        nodes.itemSearch.value = "";
        nodes.itemCategory.value = "Material";
        nodes.itemCategory.listeners.change();
        expect(nodes.itemBody.children).toHaveLength(1);
        buttons[0].listeners.click();
        expect(nodes.itemBody.children[0].children[0].children[0].textContent).toBe("Iron Ore");
    });

    test("item detail shows recipe and tool effect, and handles missing keys", async () => {
        const names = [
            "itemStatus", "itemDetails", "itemRetry", "itemName", "itemType", "itemDescription",
            "itemPrice", "itemOdds", "itemCirculation", "itemScavenge", "itemRecipeSection", "itemRecipe",
            "itemUsedInSection", "itemUsedIn",
            "itemToolBonusSection", "itemToolBonusHeading", "itemToolBonus", "itemToolRulesSection", "itemToolRules",
            "itemRawSection", "itemRawDetails", "itemSettingStatus", "itemPinRecipe", "itemPinStatus",
        ];
        const nodes = Object.fromEntries(names.map(name => [name, new Element()]));
        const fetch = vi.fn()
            .mockResolvedValueOnce({ status: 404, ok: false })
            .mockResolvedValueOnce({
                status: 200,
                ok: true,
                json: async () => ({
                    name: "Iron Pick", rarity: "Rare", category: "Tool", description: "A pick.",
                    price: 100, weight: 0, canScavenge: false,
                    circulation: "42",
                    recipe: [{ key: "fieldstone", name: "Fieldstone", quantity: 3 }],
                    usedIn: [{ key: "better_pick", name: "Better Pick", quantity: 2 }],
                    toolsWithBonus: [], blacklistTools: [],
                    toolBonus: "1.8× chance weight for Material items",
                }),
            })
            .mockResolvedValueOnce({ status: 200, ok: true, json: async () => ({ recipes: [], protectItems: false }) })
            .mockResolvedValueOnce({ status: 200, ok: true, json: async () => ({ recipes: [{ key: "iron_pick" }], protectItems: false }) });
        const context = createContext({
            fetch, URLSearchParams, location: { search: "?key=iron_pick" }, window: { detailedOverviewEnabled: vi.fn().mockResolvedValue(false) },
            document: {
                querySelector: (selector: string) => nodes[selector.slice(1)],
                createElement: () => new Element(),
                createTextNode: (text: string) => Object.assign(new Element(), { textContent: text }),
            },
        });
        runInContext(readFileSync("public/scripts/item.js", "utf8"), context);
        await vi.waitFor(() => expect(nodes.itemStatus.textContent).toContain("not found"));
        nodes.itemRetry.listeners.click();
        await vi.waitFor(() => expect(nodes.itemName.textContent).toBe("Iron Pick"));
        expect(nodes.itemDetails.className).toBe("rarity-rare");
        expect(nodes.itemRecipe.children[0].className).toBe("item-recipe-card");
        expect(nodes.itemRecipe.children[0].children[0].href).toBe("/item?key=fieldstone");
        expect(nodes.itemRecipe.children[0].children[0].textContent).toBe("Fieldstone");
        expect(nodes.itemRecipe.children[0].children[0].className).toBe("item-recipe-name");
        expect(nodes.itemRecipe.children[0].children[1].textContent).toBe("× 3");
        expect(nodes.itemRecipe.children[0].children[1].className).toBe("item-recipe-quantity");
        expect(nodes.itemToolBonus.textContent).toContain("Material");
        expect(nodes.itemScavenge.textContent).toBe("No");
        expect(nodes.itemCirculation.textContent).toBe("42");
        expect(nodes.itemUsedInSection.classList.toggle).toHaveBeenCalledWith("hidden", false);
        expect(nodes.itemUsedIn.children[0].children[0].href).toBe("/item?key=better_pick");
        expect(nodes.itemUsedIn.children[0].children[0].textContent).toBe("Better Pick");
        expect(nodes.itemUsedIn.children[0].className).toBe("item-recipe-card");
        expect(nodes.itemUsedIn.children[0].children[1].textContent).toBe("2 required");
        await vi.waitFor(() => expect(nodes.itemPinRecipe.textContent).toBe("Pin recipe"));
        nodes.itemPinRecipe.listeners.click();
        await vi.waitFor(() => expect(nodes.itemPinRecipe.textContent).toBe("Unpin recipe"));
        expect(fetch).toHaveBeenCalledWith("/api/items/pins", expect.objectContaining({
            method: "POST", body: '{"action":"pin","recipe":"iron_pick"}',
        }));
    });

    test("hides the used-in section when no recipes use an item", async () => {
        const names = [
            "itemStatus", "itemDetails", "itemRetry", "itemName", "itemType", "itemDescription",
            "itemPrice", "itemOdds", "itemCirculation", "itemScavenge", "itemRecipeSection", "itemRecipe",
            "itemUsedInSection", "itemUsedIn", "itemToolBonusSection", "itemToolBonusHeading", "itemToolBonus",
            "itemToolRulesSection", "itemToolRules", "itemRawSection", "itemRawDetails", "itemSettingStatus", "itemPinRecipe", "itemPinStatus",
        ];
        const nodes = Object.fromEntries(names.map(name => [name, new Element()]));
        const context = createContext({
            fetch: vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({
                name: "Relic", rarity: "Rare", category: "Treasure", description: "", price: 10,
                circulation: "0", canScavenge: true, recipe: [], usedIn: [], toolsWithBonus: [], blacklistTools: [],
            }) }),
            URLSearchParams, location: { search: "?key=relic" },
            window: { detailedOverviewEnabled: vi.fn().mockResolvedValue(false) },
            document: { querySelector: (selector: string) => nodes[selector.slice(1)], createElement: () => new Element() },
        });
        runInContext(readFileSync("public/scripts/item.js", "utf8"), context);
        await vi.waitFor(() => expect(nodes.itemName.textContent).toBe("Relic"));
        expect(nodes.itemUsedIn.children).toHaveLength(0);
        expect(nodes.itemUsedInSection.classList.toggle).toHaveBeenCalledWith("hidden", true);
    });

    test("renders styled item calculations and relevant effect values when enabled", async () => {
        const names = [
            "itemStatus", "itemDetails", "itemRetry", "itemName", "itemType", "itemDescription", "itemPrice",
            "itemOdds", "itemCirculation", "itemScavenge", "itemRecipeSection", "itemRecipe", "itemUsedInSection",
            "itemUsedIn", "itemToolBonusSection", "itemToolBonusHeading", "itemToolBonus", "itemToolRulesSection",
            "itemToolRules", "itemRawSection", "itemRawDetails", "itemSettingStatus", "itemEffectDetails", "itemEffectDetailsSection", "itemPinRecipe", "itemPinStatus",
        ];
        const nodes = Object.fromEntries(names.map(name => [name, new Element()]));
        const fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({
            name: "Ore", rarity: "Common", category: "Material", description: "", price: 10,
            circulation: "10", canScavenge: true, recipe: [], usedIn: [], toolsWithBonus: [], blacklistTools: [],
            rawDetails: {
                key: "ore", basePrice: 18, baseWeight: 100, recentDropScore: 12.5, adjustedWeight: 90, totalWeight: 900,
                probabilityPercent: 10, baseScavengeExperience: 20,
                toolBonus: { type: "categoryWeightMultiplier", category: "Material", multiplier: 1.8 },
                consumableBonus: null,
            },
        }) });
        const context = createContext({
            fetch, URLSearchParams, location: { search: "?key=ore" }, window: {},
            document: { querySelector: (selector: string) => nodes[selector.slice(1)], createElement: () => new Element() },
        });
        runInContext(readFileSync("public/scripts/detailed-overview.js", "utf8"), context);
        context.window.detailedOverviewEnabled = vi.fn().mockResolvedValue(true);
        runInContext(readFileSync("public/scripts/item.js", "utf8"), context);
        await vi.waitFor(() => expect(nodes.itemRawDetails.children).toHaveLength(8));
        const values = Object.fromEntries(nodes.itemRawDetails.children.map(row => [row.children[0].textContent, row.children[1].textContent]));
        expect(values).toMatchObject({
            "Item ID": "ore", "Base price": "$18", "Base weight": "100", "Recent-drop score": "12.5", "Adjusted weight": "90",
            "Total selection weight": "900", "Chance per selection": "10%", "Base XP per item": "20 XP",
        });
        expect(nodes.itemPrice.textContent).toBe("$10");
        expect(nodes.itemEffectDetails.children.map(row => row.children.map(child => child.textContent))).toEqual([
            ["Tool affects", "Material items"], ["Tool weight multiplier", "1.8×"],
        ]);
        expect(nodes.itemEffectDetailsSection.classList.toggle).toHaveBeenCalledWith("hidden", false);
        expect(runInContext('itemEffectDetails({ toolBonus: null, consumableBonus: { type: "extraFindChance", multiplier: 0.05, durationMinutes: 30 } })', context))
            .toEqual([["Extra item chance added", "5%"], ["Effect duration", "30 minutes"]]);
        expect(runInContext('itemEffectDetails({ experienceConsumable: { type: "required", amount: 3 } })', context))
            .toEqual([["Required level XP granted", "3% (minimum 1 base XP)"]]);
        expect(nodes.itemRawSection.classList.remove).toHaveBeenCalledWith("hidden");
        expect(fetch).toHaveBeenCalledWith("/api/items/ore?details=1", { cache: "no-store" });

        fetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
            name: "Small Pouch", rarity: "Common", category: "Backpack", description: "", price: 0,
            circulation: null, canScavenge: false, recipe: [], usedIn: [], toolsWithBonus: [], blacklistTools: [],
            rawDetails: {
                key: "crafted", basePrice: 0, baseWeight: 0, recentDropScore: null, adjustedWeight: 0, totalWeight: 900,
                probabilityPercent: 0, baseScavengeExperience: null, toolBonus: null, consumableBonus: null,
            },
        }) });
        await runInContext("loadItem()", context);
        const craftedValues = Object.fromEntries(nodes.itemRawDetails.children.map(row => [row.children[0].textContent, row.children[1].textContent]));
        expect(craftedValues["Base price"]).toBe("$0");
        expect(craftedValues["Recent-drop score"]).toBe("Not scavengable");
        expect(nodes.itemCirculation.textContent).toBe("Not tracked");
        expect(craftedValues["Base XP per item"]).toBe("Not scavengable");
        expect(craftedValues["Chance per selection"]).toBe("0%");
        expect(nodes.itemEffectDetails.children).toHaveLength(0);
        expect(nodes.itemEffectDetailsSection.classList.toggle).toHaveBeenLastCalledWith("hidden", true);
    });
});
