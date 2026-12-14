import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

class Element {
    textContent = "";
    className = "";
    disabled = false;
    value = "20";
    type = "";
    src = "";
    innerHTML = "";
    style = { setProperty: vi.fn() } as unknown as Record<string, string> & {
        setProperty: ReturnType<typeof vi.fn>;
    };
    dataset: Record<string, string> = {};
    children: Element[] = [];
    attributes: Record<string, string> = {};
    listeners: Record<string, () => unknown> = {};
    classList = {
        toggle: vi.fn(),
        add: vi.fn(),
        remove: vi.fn(),
    };
    addEventListener(event: string, listener: () => unknown) { this.listeners[event] = listener; }
    setAttribute(name: string, value: string) { this.attributes[name] = value; }
    append(...children: Element[]) { this.children.push(...children); }
    focus() {}
    getBoundingClientRect() {
        return { left: 400, top: 100, width: 80, height: 120 };
    }
    replaceChildren(...children: Element[]) { this.children = children; }
    querySelectorAll() { return [] as Element[]; }
    querySelector() { return new Element(); }
}

describe("Painiataro score controls", () => {
    test("uses unique IDs for the round score and score button", () => {
        const html = readFileSync("public/casino.html", "utf8");
        const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
        const painiataroIds = ids.filter(id => id.startsWith("painiataro"));
        expect(new Set(painiataroIds).size).toBe(painiataroIds.length);
    });

    test("shows the checkpoint offers and buys the selected card before continuing", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const state = {
            active: true, status: "checkpoint", bet: 100, round: 3, quota: 294, nextQuota: 529,
            quotaMultiplier: 1.4, prizeMultiplier: 1.11, payout: 111, roundScore: 300,
            handsRemaining: 2, discardsRemaining: 3, hand: [], discarded: 0, deckRemaining: 44,
            balance: 900, powers: [], shopResolved: false,
            powerOffers: [{ key: "burrowbuck", name: "Burrowbuck", rarity: "Common", ability: "Each scored card adds 14 points after the hand multiplier.", active: false, cost: 6,
                imageUrl: "/original", thumbnailUrl: "/thumbnail" }],
        };
        let rejectPurchase!: (error: Error) => void;
        const purchase = new Promise((_resolve, reject) => { rejectPurchase = reject; });
        const api = vi.fn().mockResolvedValueOnce({ ...state, status: "round-cleared" })
            .mockResolvedValueOnce(state).mockReturnValueOnce(purchase).mockResolvedValueOnce({
            ...state, shopResolved: true, payout: 105,
            powers: [{ ...state.powerOffers[0], available: false }],
        });
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: {
                createElement: () => new Element(),
                createTextNode: (text: string) => { const element = new Element(); element.textContent = text; return element; },
                querySelectorAll: () => [],
                querySelector: () => new Element(),
            },
            window: {}, $: node, api, balance: 900, format: (value: number) => `$${value}`,
            setBalance: vi.fn(), selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });
        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        await node("#painiataroNextRound").listeners.click();
        expect(node("#painiataroContinue").disabled).toBe(true);
        expect(node("#painiataroCheckpointQuota").textContent).toContain("529");
        const offer = node("#painiataroOffers").children[0];
        const artwork = offer.children[0].children[0].children[0];
        const image = artwork.children[0];
        expect(image.src).toBe("/thumbnail");
        image.listeners.error();
        expect(image.src).toBe("/original");
        image.listeners.error();
        expect(artwork.children[0].textContent).toBe("Burrowbuck");
        expect(offer.children[1].textContent).toContain("Each scored card adds 14 points");
        expect(offer.children[2].textContent).toBe("Buy $6");
        expect(offer.children[2].disabled).toBe(false);
        const pending = offer.children[2].listeners.click();
        expect(node("#painiataroOffers").children[0].children[2].disabled).toBe(true);
        rejectPurchase(new Error("Purchase failed"));
        await pending;
        expect(node("#painiataroShopMessage").textContent).toBe("Purchase failed");
        const retry = node("#painiataroOffers").children[0].children[2];
        expect(retry.disabled).toBe(false);
        await retry.listeners.click();
        expect(api).toHaveBeenLastCalledWith("/painiataro/shop", expect.objectContaining({
            body: JSON.stringify({ action: "buy", key: "burrowbuck" }),
        }));
        expect(node("#painiataroContinue").disabled).toBe(false);
        expect(node("#painiataroPowers").children).toHaveLength(5);
        node("#painiataroPowers").children[0].children[0].listeners.click();
        expect(node("#painiataroPowers").children[0].children[0].children[0].textContent)
            .toContain("Each scored card adds 14 points");
    });

    test("flips an active power and sends the selected card on activation", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const state = {
            active: true, status: "playing", bet: 20, round: 4, quota: 529, nextQuota: 952,
            quotaMultiplier: 1.8, prizeMultiplier: 4, payout: 80, roundScore: 0,
            handsRemaining: 3, discardsRemaining: 0, discarded: 0, deckRemaining: 44, balance: 980,
            hand: [{ id: "A♠", rank: "A", suit: "♠" }],
            powers: [{ key: "sootsqueak", name: "Sootsqueak", rarity: "Common",
                ability: "Discard one card.", active: true, available: true, cooldownRounds: 0 }],
        };
        const api = vi.fn().mockResolvedValueOnce(state).mockResolvedValueOnce({
            ...state, powers: [{ ...state.powers[0], available: false, cooldownRounds: 1 }],
        });

        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: {
                createElement: () => new Element(),
                querySelectorAll: () => [],
                querySelector: () => new Element(),
            },
            window: {}, $: node, api, balance: 980, format: (value: number) => `$${value}`,
            setBalance: vi.fn(), selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });
        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        node("#painiataroPowers").children[0].children[0].listeners.click();
        await node("#painiataroPowers").children[0].children[1].listeners.click();
        expect(api).toHaveBeenCalledTimes(1);
        expect(node("#painiataroResult").textContent).toContain("Select exactly one card");
        node("#painiataroHand").children[0].listeners.click();
        await node("#painiataroPowers").children[0].children[1].listeners.click();
        expect(api).toHaveBeenLastCalledWith("/painiataro/power", expect.objectContaining({
            body: JSON.stringify({ key: "sootsqueak", cardIds: ["A♠"] }),
        }));
        const cooldownFace = node("#painiataroPowers").children[0].children[0];
        expect(cooldownFace.classList.add).toHaveBeenCalledWith("cooldown");
        expect(cooldownFace.dataset.cooldown).toBe("1 round");
        expect(node("#painiataroPowers").children[0].children.some(
            child => child.className.includes("painiataro-power-activate"))).toBe(false);
    });

    test.each([
        ["sootsqueak", false], ["sootsqueak", true], ["rippletail", false], ["rippletail", true],
    ])("enables %s after cooldown without another flip (flipped: %s)", async (key, flipped) => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const state = {
            active: true, status: "round-cleared", bet: 20, round: 2, quota: 180, nextQuota: 216,
            quotaMultiplier: 1.2, prizeMultiplier: 1.09, payout: 22, roundScore: 0,
            handsRemaining: 3, discardsRemaining: 3, discarded: 0, deckRemaining: 44,
            balance: 980, hand: [{ id: "A♠", rank: "A", suit: "♠" }],
            powers: [{ key, name: key, rarity: "Common",
                ability: "Active ability.", active: true, available: false, cooldownRounds: 1 }],
        };
        let rejectActivation!: (error: Error) => void;
        const activation = new Promise((_resolve, reject) => { rejectActivation = reject; });
        const api = vi.fn().mockResolvedValueOnce(state).mockResolvedValueOnce({
            ...state, status: "playing", round: 3, powers: [{ ...state.powers[0], available: true, cooldownRounds: 0 }],
        }).mockReturnValueOnce(activation).mockResolvedValueOnce({
            ...state, status: "playing", round: 3,
        });
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: { createElement: () => new Element(), querySelectorAll: () => [], querySelector: () => new Element() },
            window: {}, $: node, api, balance: 980, format: (value: number) => `$${value}`,
            setBalance: vi.fn(), selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });
        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        if (flipped) node("#painiataroPowers").children[0].children[0].listeners.click();
        await node("#painiataroNextRound").listeners.click();
        const wrapper = node("#painiataroPowers").children[0];
        const activate = wrapper.children[1];
        expect(activate.textContent).toBe("Activate");
        expect(activate.disabled).toBe(false);
        if (flipped) expect(wrapper.children[0].classList.add).toHaveBeenCalledWith("flipped");
        node("#painiataroHand").children[0].listeners.click();
        const pending = activate.listeners.click();
        expect(activate.disabled).toBe(true);
        rejectActivation(new Error("Activation failed"));
        await pending;
        expect(activate.disabled).toBe(false);
        expect(node("#painiataroPowers").children[0]).toBe(wrapper);
        expect(node("#painiataroResult").textContent).toBe("Activation failed");
        await activate.listeners.click();
        expect(api).toHaveBeenLastCalledWith("/painiataro/power", expect.objectContaining({
            body: JSON.stringify({ key, cardIds: ["A♠"] }),
        }));
        expect(node("#painiataroPowers").children[0].children.some(
            child => child.textContent === "Activate")).toBe(false);
    });

    test("shows selectable replacement cards with their abilities", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const powers = [
            { key: "burrowbuck", name: "Burrowbuck", rarity: "Common", ability: "Adds 14 per scoring card.", active: false },
            { key: "shellbit", name: "Shellbit", rarity: "Common", ability: "Spades add 30 chips.", active: false },
            { key: "acornip", name: "Acornip", rarity: "Common", ability: "Clubs add 30 chips.", active: false },
            { key: "daisydot", name: "Daisydot", rarity: "Common", ability: "Aces add 30 chips.", active: false },
            { key: "sootsqueak", name: "Sootsqueak", rarity: "Common", ability: "Discard one card per round.", active: true },
        ];
        const state = {
            active: true, status: "checkpoint", bet: 20, round: 3, quota: 166, nextQuota: 175,
            quotaMultiplier: 1.05, prizeMultiplier: 1.11, payout: 22, roundScore: 200,
            handsRemaining: 1, discardsRemaining: 3, hand: [], discarded: 0, deckRemaining: 44,
            balance: 980, powers, shopResolved: false,
            powerOffers: [{ key: "coinling", name: "Coinling", rarity: "Uncommon", ability: "×1.2 score.", active: false, cost: 3 }],
        };
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: { createElement: () => new Element(), querySelectorAll: () => [], querySelector: () => new Element() },
            window: {}, $: node, api: vi.fn().mockResolvedValue(state), balance: 980,
            format: (value: number) => `$${value}`, setBalance: vi.fn(), selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });
        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        const cards = node("#painiataroReplaceCards").children;
        expect(cards).toHaveLength(5);
        expect(cards[4].children[2].textContent).toBe("Discard one card per round.");
        cards[3].listeners.click();
        expect(node("#painiataroReplaceSlot").value).toBe("3");
        expect(node("#painiataroReplaceCards").children[3].attributes["aria-pressed"]).toBe("true");
    });

    test("shows all owned companions while choosing and offers the round 30 skin", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const powers = [
            { key: "burrowbuck", name: "Burrowbuck", rarity: "Common", ability: "Adds 14 per scored card.", active: false },
            { key: "shellbit", name: "Shellbit", rarity: "Common", ability: "Spades add 30 chips.", active: false },
        ];
        const state = {
            active: true, status: "checkpoint", bet: 20, round: 30, quota: 166, nextQuota: 175,
            quotaMultiplier: 1.05, prizeMultiplier: 1.11, payout: 22, roundScore: 200,
            handsRemaining: 1, discardsRemaining: 3, hand: [], discarded: 0, deckRemaining: 44,
            balance: 980, powers, pelts: [], peltUsed: false, shopResolved: false, skinAvailable: true, skinCost: 11,
            powerOffers: [{ key: "coinling", name: "Coinling", rarity: "Uncommon", ability: "×1.2 score.", active: false, cost: 3 }],
        };
        const api = vi.fn().mockResolvedValue(state);
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: { createElement: () => new Element(), querySelectorAll: () => [], querySelector: () => new Element() },
            window: {}, $: node, api, balance: 980, format: (value: number) => `$${value}`,
            setBalance: vi.fn(), selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });
        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        expect(node("#painiataroReplaceCards").children).toHaveLength(2);
        expect(node("#painiataroReplaceCards").children.map(card => card.children[0].textContent))
            .toEqual(["Burrowbuck", "Shellbit"]);
        expect(node("#painiataroReplaceCards").children[0].disabled).toBe(true);
        expect(node("#painiataroSkinCheckpoint").classList.toggle).toHaveBeenCalledWith("hidden", false);
        node("#painiataroSkinCheckpoint").listeners.click();
        expect(node("#painiataroSkinCost").textContent).toContain("$11");
        expect(node("#painiataroSkinOptions").children[0].textContent).toContain("Burrowbuck");
        node("#painiataroSkinOptions").children[0].listeners.click();
        expect(node("#painiataroSkinConfirm").disabled).toBe(false);
        await node("#painiataroSkinConfirm").listeners.click();
        expect(api).toHaveBeenLastCalledWith("/painiataro/shop", expect.objectContaining({
            body: JSON.stringify({ action: "skin", key: "burrowbuck" }),
        }));
    });

    test("offers skinning during a later active round and requires confirmation", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const state = {
            active: true, status: "playing", bet: 100, round: 31, quota: 1000, nextQuota: 1100,
            quotaMultiplier: 1.1, prizeMultiplier: 1.5, payout: 151, roundScore: 0,
            handsRemaining: 3, discardsRemaining: 3, hand: [], discarded: 0, deckRemaining: 52,
            balance: 900, powers: [{ key: "shellbit", name: "Shellbit", rarity: "Common",
                ability: "Spades add 30 chips.", active: false }], pelts: [], skinAvailable: true, skinCost: 76,
        };
        const api = vi.fn().mockResolvedValue(state);
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: { createElement: () => new Element(), querySelectorAll: () => [], querySelector: () => new Element() },
            window: {}, $: node, api, balance: 900, format: (value: number) => `$${value}`,
            setBalance: vi.fn(), selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });
        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        expect(node("#painiataroSkinPlay").classList.toggle).toHaveBeenCalledWith("hidden", false);
        node("#painiataroSkinPlay").listeners.click();
        expect(node("#painiataroSkinCost").textContent).toContain("$76");
        expect(node("#painiataroSkinConfirm").disabled).toBe(true);
        node("#painiataroSkinOptions").children[0].listeners.click();
        expect(node("#painiataroSkinConfirm").disabled).toBe(false);
        expect(api).toHaveBeenCalledTimes(1);
        node("#painiataroSkinCancel").listeners.click();
        expect(api).toHaveBeenCalledTimes(1);
    });

    test("allows an active skinned pelt to use its power", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const state = {
            active: true, status: "playing", bet: 100, round: 31, quota: 1000, nextQuota: 1100,
            quotaMultiplier: 1.1, prizeMultiplier: 1.5, payout: 151, roundScore: 0,
            handsRemaining: 3, discardsRemaining: 3, hand: [], discarded: 0, deckRemaining: 52,
            balance: 900, powers: [], pelts: [{ key: "rippletail", name: "Rippletail",
                ability: "Activate to lower this round's quota.", available: true }],
        };
        const api = vi.fn().mockResolvedValue(state);
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: { createElement: () => new Element(), querySelectorAll: () => [], querySelector: () => new Element() },
            window: {}, $: node, api, balance: 900, format: (value: number) => `$${value}`,
            setBalance: vi.fn(), selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });
        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        const activate = node("#painiataroPelts").children[1];
        expect(activate.textContent).toBe("Activate Rippletail pelt");
        await activate.listeners.click();
        expect(api).toHaveBeenLastCalledWith("/painiataro/power", expect.objectContaining({
            body: JSON.stringify({ key: "rippletail", cardIds: [] }),
        }));
    });

    test("selects a card and submits a score action", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const active = {
            active: true,
            status: "playing",
            bet: 20,
            round: 1,
            quota: 150,
            quotaMultiplier: 1.4,
            prizeMultiplier: 1.07,
            payout: 21,
            roundScore: 0,
            turnsUsed: 0,
            handsRemaining: 3,
            discardsRemaining: 3,
            hand: [
                { id: "K♠", rank: "K", suit: "♠" },
                { id: "K♥", rank: "K", suit: "♥" },
            ],
            discarded: 0,
            deckRemaining: 50,
            balance: 980,
        };
        const scored = {
            ...active,
            roundScore: 68,
            turnsUsed: 1,
            handsRemaining: 2,
            discardsRemaining: 3,
            lastAction: "score",
            lastScore: {
                name: "Pair",
                cardTotal: 24,
                score: 68,
                scoringCards: active.hand,
            },
            lastCards: active.hand,
            nextQuota: 210,
            hand: [{ id: "3♣", rank: "3", suit: "♣" }],
        };
        const api = vi.fn()
            .mockResolvedValueOnce(active)
            .mockResolvedValueOnce(scored);
        const setBalance = vi.fn();
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: {
                createElement: () => new Element(),
                querySelectorAll: () => [],
                querySelector: () => new Element(),
            },
            window: {},
            $: node,
            api,
            balance: 1000,
            format: (value: number) => `$${value}`,
            setBalance,
            selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn((callback: () => void) => callback()),
        });

        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        expect(node("#painiataroHand").children).toHaveLength(2);
        expect(node("#painiataroHand").children.every(card => card.className.includes("dealt")))
            .toBe(true);
        expect(node("#painiataroHand").children[0].style.setProperty)
            .toHaveBeenCalledWith("--painiataro-deal-x", "0px");

        node("#painiataroHand").children[0].listeners.click();
        node("#painiataroHand").children[1].listeners.click();
        await node("#painiataroScore").listeners.click();

        expect(api).toHaveBeenLastCalledWith("/painiataro/action", expect.objectContaining({
            body: JSON.stringify({ action: "score", cardIds: ["K♠", "K♥"] }),
        }));
        expect(node("#painiataroResult").textContent).toBe("Pair scored 68 with K♠ K♥.");
        expect(node("#painiataroSelection").textContent).toBe("Select 1–5 cards");
        expect(setBalance).toHaveBeenLastCalledWith(980);
        expect(node("#painiataroHand").children[0].className).toContain("dealt");
        expect(node("#painiataroHand").children.every(card => !card.disabled)).toBe(true);
    });

    test.each([
        [null, "Pair · (10 + 16) × 2 = 52"],
        [{ kind: "no-pairs", name: "The Divider", description: "", difficulty: "Hard", reward: 0.15 }, "Pair · 0 (Pair blocked) = 0"],
    ])("previews a selected hand with boss %s", async (boss, expected) => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const active = {
            active: true, status: "playing", bet: 20, round: 1, quota: 150,
            quotaMultiplier: 1.4, prizeMultiplier: 1.07, payout: 21,
            roundScore: 0, turnsUsed: 0, handsRemaining: 3,
            discardsRemaining: 3, nextQuota: 210, discarded: 0, deckRemaining: 44,
            balance: 980, boss,
            hand: [
                { id: "8♠", rank: "8", suit: "♠" },
                { id: "8♥", rank: "8", suit: "♥" },
            ],
        };
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: {
                createElement: () => new Element(),
                querySelectorAll: () => [],
                querySelector: () => new Element(),
            },
            window: {},
            $: node,
            api: vi.fn().mockResolvedValue(active),
            balance: 1000,
            format: (value: number) => `$${value}`,
            setBalance: vi.fn(),
            selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });
        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        node("#painiataroHand").children[0].listeners.click();
        node("#painiataroHand").children[1].listeners.click();
        expect(node("#painiataroSelection").textContent).toBe(expected);
        expect(node("#painiataroSelection").textContent).not.toContain("X");
    });

    test.each([false, true])("shows stacked chip bonuses without spinning power slots (double: %s)", async (double) => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const active = {
            active: true, status: "playing", bet: 20, round: 1, quota: 150, nextQuota: 210,
            quotaMultiplier: 1.4, prizeMultiplier: 1.07, payout: 21,
            roundScore: 0, handsRemaining: 3, discardsRemaining: 3,
            discarded: 0, deckRemaining: 44, balance: 980,
            hand: [{ id: "A♠", rank: "A", suit: "♠" }],
            powers: [
                { key: "shellbit", name: "Shellbit", rarity: "Common", ability: "Spades.", active: false },
                { key: "daisydot", name: "Daisydot", rarity: "Common", ability: "Aces.", active: false },
                ...(double ? [{ key: "tidepincer", name: "Tidepincer", rarity: "Uncommon", ability: "Double aces.", active: false }] : []),
            ],
        };
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: {
                createElement: () => new Element(),
                querySelectorAll: () => [],
                querySelector: () => new Element(),
            },
            window: {}, $: node, api: vi.fn().mockResolvedValue(active), balance: 1000,
            format: (value: number) => `$${value}`, setBalance: vi.fn(), selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });
        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        const powerCard = node("#painiataroPowers").children[0].children[0];
        node("#painiataroHand").children[0].listeners.click();
        const chipBonus = double ? 131 : 60;
        expect(node("#painiataroHand").children[0].dataset.chipBonus).toBe(`+${chipBonus} chips`);
        expect(node("#painiataroHand").children[0].attributes["aria-label"])
            .toBe(`A ♠, +${chipBonus} chips`);
        expect(node("#painiataroSelection").textContent).toContain(double ? "(5 + 142) × 1 = 147" : "(5 + 71) × 1 = 76");
        expect(node("#painiataroPowers").children[0].children[0].classList.add)
            .not.toHaveBeenCalled();
        expect(node("#painiataroPowers").children[0].children[0]).toBe(powerCard);
        expect(node("#painiataroPowers").children[0].children[1].textContent)
            .toContain("Spades");
    });

    test("flips a power only when that power is clicked and exposes readable help", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const active = {
            active: true, status: "playing", bet: 20, round: 1, quota: 150,
            quotaMultiplier: 1.4, prizeMultiplier: 1.07, payout: 21, roundScore: 0,
            handsRemaining: 3, discardsRemaining: 3, discarded: 0, deckRemaining: 44,
            balance: 980, hand: [{ id: "2♠", rank: "2", suit: "♠" }],
            powers: [{ key: "burrowbuck", name: "Burrowbuck", rarity: "Common",
                ability: "Each scored card adds 14 points after the hand multiplier.", active: false }],
        };
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: { createElement: () => new Element(), querySelectorAll: () => [], querySelector: () => new Element() },
            window: {}, $: node, api: vi.fn().mockResolvedValue(active), balance: 1000,
            format: (value: number) => `$${value}`, setBalance: vi.fn(), selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });
        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        node("#painiataroPowers").children[0].children[0].listeners.click();
        const face = node("#painiataroPowers").children[0].children[0];
        expect(face.classList.add).toHaveBeenCalledWith("flipped");
        expect(face.children[0].textContent).toContain("Burrowbuck — Each scored card adds 14 points");
    });

    test("opens the deck viewer in suit and descending value order", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const active = {
            active: true, status: "playing", bet: 20, round: 1, quota: 150, nextQuota: 210,
            quotaMultiplier: 1.4, prizeMultiplier: 1.07, payout: 21,
            roundScore: 0, handsRemaining: 3, discardsRemaining: 3,
            discarded: 0, deckRemaining: 4, balance: 980, hand: [],
            deckCards: [
                { id: "2♠", rank: "2", suit: "♠" },
                { id: "A♥", rank: "A", suit: "♥" },
                { id: "K♠", rank: "K", suit: "♠" },
                { id: "3♥", rank: "3", suit: "♥" },
            ],
        };
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: {
                createElement: () => new Element(),
                querySelectorAll: () => [],
                querySelector: () => new Element(),
            },
            window: {}, $: node, api: vi.fn().mockResolvedValue(active), balance: 1000,
            format: (value: number) => `$${value}`, setBalance: vi.fn(), selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });

        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        node("#painiataroDeckButton").listeners.click();
        expect(node("#painiataroDeckCards").children.map(card => card.attributes["aria-label"]))
            .toEqual(["K ♠", "2 ♠", "A ♥", "3 ♥"]);
        expect(node("#painiataroDeckViewer").classList.toggle)
            .toHaveBeenCalledWith("hidden", false);
        node("#painiataroDeckClose").listeners.click();
        expect(node("#painiataroDeckViewer").classList.toggle)
            .toHaveBeenLastCalledWith("hidden", true);
    });

    test("shows power badges only on selected cards that contribute to the hand", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const active = {
            active: true, status: "playing", bet: 20, round: 1, quota: 150, nextQuota: 210,
            quotaMultiplier: 1.4, prizeMultiplier: 1.07, payout: 21,
            roundScore: 0, handsRemaining: 3, discardsRemaining: 3,
            discarded: 0, deckRemaining: 44, balance: 980,
            hand: [
                { id: "K♠", rank: "K", suit: "♠" },
                { id: "K♠2", rank: "K", suit: "♠" },
                { id: "A♠", rank: "A", suit: "♠" },
            ],
            powers: [{ key: "shellbit", name: "Shellbit", rarity: "Common", ability: "Spades.", active: false }],
        };
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: { createElement: () => new Element(), querySelectorAll: () => [], querySelector: () => new Element() },
            window: {}, $: node, api: vi.fn().mockResolvedValue(active), balance: 1000,
            format: (value: number) => `$${value}`, setBalance: vi.fn(), selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });

        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        node("#painiataroHand").children.forEach(card => card.listeners.click());
        const cards = node("#painiataroHand").children;
        expect(node("#painiataroSelection").textContent).toBe("Pair · (10 + 84) × 2 = 188");
        expect(cards.filter(card => card.dataset.chipBonus)).toHaveLength(2);
        expect(cards.find(card => card.attributes["aria-label"].startsWith("A ♠"))?.dataset.chipBonus)
            .toBeUndefined();
    });

    test("adds Burrowbuck after multiplication for every scoring card", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const active = {
            active: true, status: "playing", bet: 20, round: 1, quota: 150, nextQuota: 180,
            quotaMultiplier: 1.2, prizeMultiplier: 1.07, payout: 21, roundScore: 0,
            handsRemaining: 3, discardsRemaining: 3, discarded: 0, deckRemaining: 44,
            balance: 980,
            hand: [
                { id: "8♠", rank: "8", suit: "♠" },
                { id: "8♥", rank: "8", suit: "♥" },
                { id: "A♣", rank: "A", suit: "♣" },
            ],
            powers: [{ key: "burrowbuck", name: "Burrowbuck", rarity: "Common",
                ability: "Each scored card adds 14 points after the hand multiplier.", active: false }],
        };
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: { createElement: () => new Element(), querySelectorAll: () => [], querySelector: () => new Element() },
            window: {}, $: node, api: vi.fn().mockResolvedValue(active), balance: 1000,
            format: (value: number) => `$${value}`, setBalance: vi.fn(), selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });
        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        node("#painiataroHand").children.forEach(card => card.listeners.click());
        expect(node("#painiataroSelection").textContent)
            .toBe("Pair · (10 + 16) × 2 + 2 × 14 = 80");
    });

    test("shows how far a cleared quota was beaten by", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const active = {
            active: true, status: "round-cleared", bet: 20, round: 1, quota: 150, nextQuota: 210,
            quotaMultiplier: 1.4, prizeMultiplier: 1.07, payout: 21,
            roundScore: 183, handsRemaining: 2, discardsRemaining: 3,
            discarded: 0, deckRemaining: 44, balance: 980, hand: [],
        };
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: { createElement: () => new Element(), querySelectorAll: () => [], querySelector: () => new Element() },
            window: {}, $: node, api: vi.fn().mockResolvedValue(active), balance: 1000,
            format: (value: number) => `$${value}`, setBalance: vi.fn(), selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });

        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        expect(node("#painiataroNextQuota").textContent)
            .toBe("You beat the quota by 33 points. New quota: 210");
        expect(node("#painiataroHand").children.every(card => !card.className.includes("dealt")))
            .toBe(true);
    });

    test("shows a loss overlay and resets to the bet controls", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const lost = {
            active: false, status: "lost", bet: 20, round: 2, quota: 180,
            quotaMultiplier: 1.2, prizeMultiplier: 1.09, payout: 22, roundScore: 45,
            handsRemaining: 0, discardsRemaining: 1, discarded: 2, deckRemaining: 40,
            balance: 980, hand: [{ id: "A♠", rank: "A", suit: "♠" }],
        };
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: { createElement: () => new Element(), querySelectorAll: () => [], querySelector: () => new Element() },
            window: {}, $: node, api: vi.fn().mockResolvedValue(lost), balance: 1000,
            format: (value: number) => `$${value}`, setBalance: vi.fn(), selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });

        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        expect(node("#painiataroLost").classList.toggle).toHaveBeenCalledWith("hidden", false);
        expect(node("#painiataroPlayArea").classList.toggle).toHaveBeenCalledWith("hidden", true);
        node("#painiataroLostAgain").listeners.click();
        expect(node("#painiataroLost").classList.toggle).toHaveBeenLastCalledWith("hidden", true);
        expect(node("#painiataroStartControls").classList.toggle)
            .toHaveBeenLastCalledWith("hidden", false);
    });

    test("shows the boss rule and enforces its selection limit", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const state = {
            active: true, status: "playing", bet: 20, round: 3, quota: 200, nextQuota: 175,
            quotaMultiplier: 1.05, prizeMultiplier: 1.11, payout: 22, roundScore: 0,
            handsRemaining: 3, discardsRemaining: 3, discarded: 0, deckRemaining: 44,
            balance: 980, maxSelectedCards: 4,
            boss: { name: "The Gatekeeper", description: "You may score at most 4 selected cards per hand." },
            hand: ["A", "K", "Q", "J", "10"].map(rank =>
                ({ id: `${rank}♠`, rank, suit: "♠" })),
        };
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: { createElement: () => new Element(), querySelectorAll: () => [], querySelector: () => new Element() },
            window: {}, $: node, api: vi.fn().mockResolvedValue(state), balance: 980,
            format: (value: number) => `$${value}`, setBalance: vi.fn(), selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });

        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        expect(node("#painiataroBoss").classList.toggle).toHaveBeenCalledWith("hidden", false);
        expect(node("#painiataroBossName").textContent).toBe("The Gatekeeper");
        node("#painiataroHand").children.forEach(card => card.listeners.click());
        expect(node("#painiataroHand").children.filter(card =>
            card.attributes["aria-pressed"] === "true")).toHaveLength(4);
        expect(node("#painiataroResult").textContent).toContain("at most 4 cards");
    });

    test("offers two bosses and starts the chosen boss round", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const bossSelect = {
            active: true, status: "boss-select", bet: 20, round: 3, quota: 200, nextQuota: 175,
            quotaMultiplier: 1.05, prizeMultiplier: 1.11, payout: 22, roundScore: 0,
            handsRemaining: 3, discardsRemaining: 3, discarded: 0, deckRemaining: 0,
            balance: 980, hand: [], boss: null,
            bossOffers: [
                { kind: "short-hands", name: "The Hourglass", description: "Only 2 scored hands.", difficulty: "Medium", reward: 0.1 },
                { kind: "face-tax", name: "The Tithe", description: "Face cards lose chips.", difficulty: "Easy", reward: 0.05 },
            ],
        };
        const api = vi.fn().mockResolvedValueOnce(bossSelect).mockResolvedValueOnce({
            ...bossSelect, status: "playing", boss: bossSelect.bossOffers[0], bossOffers: [],
            hand: [{ id: "A♠", rank: "A", suit: "♠" }], deckRemaining: 51,
        });
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: { createElement: () => new Element(), querySelectorAll: () => [], querySelector: () => new Element() },
            window: {}, $: node, api, balance: 980, format: (value: number) => `$${value}`,
            setBalance: vi.fn(), selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });
        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        expect(node("#painiataroBossChoice").classList.toggle).toHaveBeenCalledWith("hidden", false);
        expect(node("#painiataroBossOptions").children).toHaveLength(2);
        expect(node("#painiataroBossOptions").children[0].children[1].textContent).toBe("Medium · +0.10× reward");
        expect(node("#painiataroBossOptions").children[1].children[1].textContent).toBe("Easy · +0.05× reward");
        await node("#painiataroBossOptions").children[0].listeners.click();
        expect(api).toHaveBeenLastCalledWith("/painiataro/boss", expect.objectContaining({
            body: JSON.stringify({ kind: "short-hands" }),
        }));
        expect(node("#painiataroHand").children[0].className).toContain("dealt");
        expect(node("#painiataroBossReward").textContent).toContain("Medium · +0.10× reward");
    });

    test("enables boss choices after continuing and after a failed selection", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const cleared = {
            active: true, status: "round-cleared", bet: 20, round: 2, quota: 150, nextQuota: 158,
            quotaMultiplier: 1.05, prizeMultiplier: 1.07, payout: 21, roundScore: 160,
            handsRemaining: 2, discardsRemaining: 3, discarded: 0, deckRemaining: 44,
            balance: 980, hand: [],
        };
        const bossSelect = {
            ...cleared, status: "boss-select", round: 3, roundScore: 0,
            bossOffers: [
                { kind: "short-hands", name: "The Hourglass", description: "Only 2 scored hands." },
                { kind: "face-tax", name: "The Tithe", description: "Face cards lose chips." },
            ],
        };
        let rejectSelection!: (error: Error) => void;
        const selection = new Promise((_resolve, reject) => { rejectSelection = reject; });
        const api = vi.fn().mockResolvedValueOnce(cleared).mockResolvedValueOnce(bossSelect)
            .mockReturnValueOnce(selection).mockResolvedValueOnce({
                ...bossSelect, status: "playing", boss: bossSelect.bossOffers[1], bossOffers: [],
            });
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: { createElement: () => new Element(), querySelectorAll: () => [], querySelector: () => new Element() },
            window: {}, $: node, api, balance: 980, format: (value: number) => `$${value}`,
            setBalance: vi.fn(), selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });
        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        await node("#painiataroNextRound").listeners.click();
        expect(node("#painiataroBossOptions").children.map(button => button.disabled)).toEqual([false, false]);

        const pending = node("#painiataroBossOptions").children[0].listeners.click();
        expect(node("#painiataroBossOptions").children.map(button => button.disabled)).toEqual([true, true]);
        rejectSelection(new Error("Selection failed"));
        await pending;
        expect(node("#painiataroBossError").textContent).toBe("Selection failed");
        expect(node("#painiataroBossOptions").children.map(button => button.disabled)).toEqual([false, false]);

        await node("#painiataroBossOptions").children[1].listeners.click();
        expect(api).toHaveBeenLastCalledWith("/painiataro/boss", expect.objectContaining({
            body: JSON.stringify({ kind: "face-tax" }),
        }));
        expect(node("#painiataroBossError").textContent).toBe("");
    });

    test("deals the next round once after continuing from an overlay", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const cleared = {
            active: true, status: "round-cleared", bet: 20, round: 1, quota: 150, nextQuota: 158,
            quotaMultiplier: 1.05, prizeMultiplier: 1.07, payout: 21, roundScore: 160,
            handsRemaining: 2, discardsRemaining: 3, discarded: 0, deckRemaining: 44,
            balance: 980, hand: [{ id: "A♠", rank: "A", suit: "♠" }],
        };
        const next = {
            ...cleared, status: "playing", round: 2, quota: 158, roundScore: 0,
            hand: [{ id: "A♠", rank: "A", suit: "♠" }],
        };
        const api = vi.fn().mockResolvedValueOnce(cleared).mockResolvedValueOnce(next);
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: { createElement: () => new Element(), querySelectorAll: () => [], querySelector: () => new Element() },
            window: {}, $: node, api, balance: 980, format: (value: number) => `$${value}`,
            setBalance: vi.fn(), selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });
        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        expect(node("#painiataroHand").children[0].className).not.toContain("dealt");
        await node("#painiataroNextRound").listeners.click();
        expect(node("#painiataroHand").children[0].className).toContain("dealt");
    });

    test("sorts the display by value or suit without changing card IDs", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element();
        const active = {
            active: true, status: "playing", bet: 20, round: 1, quota: 150,
            quotaMultiplier: 1.4, prizeMultiplier: 1.07, payout: 21,
            roundScore: 0, turnsUsed: 0, handsRemaining: 3,
            discardsRemaining: 3, nextQuota: 210, discarded: 0, deckRemaining: 44,
            balance: 980,
            hand: [
                { id: "K♠", rank: "K", suit: "♠" },
                { id: "2♥", rank: "2", suit: "♥" },
                { id: "5♣", rank: "5", suit: "♣" },
                { id: "2♠", rank: "2", suit: "♠" },
            ],
        };
        const sortButtons = [new Element(), new Element()];
        sortButtons[0].dataset.painiataroSort = "value";
        sortButtons[1].dataset.painiataroSort = "suit";
        const context = createContext({
            location: { pathname: "/beta/casino" },
            localStorage: { getItem: vi.fn(), setItem: vi.fn() },
            document: {
                createElement: () => new Element(),
                querySelectorAll: (selector: string) => selector === "[data-painiataro-sort]" ? sortButtons : [],
                querySelector: () => new Element(),
            },
            window: {},
            $: node,
            api: vi.fn().mockResolvedValue(active),
            balance: 1000,
            format: (value: number) => `$${value}`,
            setBalance: vi.fn(),
            selectGame: vi.fn(),
            sound: { card: vi.fn(), chips: vi.fn(), win: vi.fn(), lose: vi.fn(), fold: vi.fn(), chip: vi.fn() },
            setTimeout: vi.fn(),
        });
        runInContext(readFileSync("public/scripts/painiataro.js", "utf8"), context);
        await context.window.resumePainiataro(false);
        expect(node("#painiataroHand").children.map(card => card.attributes["aria-label"]))
            .toEqual(["K ♠", "5 ♣", "2 ♠", "2 ♥"]);
        expect(node("#painiataroHand").children.map(card => card.className))
            .toEqual([
                expect.stringContaining("spades"),
                expect.stringContaining("clubs"),
                expect.stringContaining("spades"),
                expect.stringContaining("hearts"),
            ]);

        sortButtons[1].listeners.click();
        expect(node("#painiataroHand").children.map(card => card.attributes["aria-label"]))
            .toEqual(["2 ♠", "K ♠", "2 ♥", "5 ♣"]);
    });
});
