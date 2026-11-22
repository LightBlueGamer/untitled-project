import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

class Element {
    className = "";
    textContent = "";
    value = "";
    children: Element[] = [];
    attributes: Record<string, string> = {};
    listeners: Record<string, () => unknown> = {};
    style: Record<string, string> = {};
    classList = { toggle: vi.fn(), add: vi.fn(), contains: vi.fn().mockReturnValue(false) };
    constructor(public tag: string) {}
    append(...children: Element[]) { this.children.push(...children); }
    replaceChildren(...children: Element[]) { this.children = children; }
    setAttribute(name: string, value: string) { this.attributes[name] = value; }
    addEventListener(event: string, listener: () => unknown) { this.listeners[event] = listener; }
}

function find(node: Element, className: string): Element {
    if (node.className.split(" ").includes(className)) return node;
    for (const child of node.children) {
        const found = findOptional(child, className);
        if (found) return found;
    }
    throw new Error(`Missing ${className}`);
}

function findOptional(node: Element, className: string): Element | undefined {
    if (node.className.split(" ").includes(className)) return node;
    for (const child of node.children) {
        const found = findOptional(child, className);
        if (found) return found;
    }
    return undefined;
}

describe("House Learns poker display", () => {
    test("renders the shared poker table, hidden and revealed cards, and working controls", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element("div");
        const game = {
            hand: 1, stage: "preflop", blind: 20, board: [], pot: 30,
            player: { chips: 90, bet: 10, hole: [{ rank: "A", suit: "♠" }, { rank: "Q", suit: "♥" }], currentHand: "High card" },
            bot: { chips: 80, bet: 20, hole: [] }, toCall: 10, minRaiseTo: 40, maxRaiseTo: 100, message: "Your turn.",
            winner: null as string | null,
        };
        const match = { id: "match", revision: 3, status: "active", deadline: "2099-01-01", payout: "0", unclaimed: "0", reason: "Tournament completed.", game };
        const stats = { pool: "100", games: "3", houseWins: "2" };
        const api = vi.fn().mockResolvedValue({ match, stats });
        const window = { clearTimeout: vi.fn(), setTimeout: vi.fn(), matchMedia: () => ({ matches: false }), confirm: vi.fn().mockReturnValue(true) };
        const context = createContext({
            $: node, window, document: { createElement: (tag: string) => new Element(tag) },
            setTimeout: vi.fn(), format: (value: number) => `$${value}`, api, refreshBalance: vi.fn(), sound: { card: vi.fn(), chips: vi.fn(), knock: vi.fn(), fold: vi.fn() },
        });
        runInContext(readFileSync("public/scripts/pokerCards.js", "utf8"), context);
        runInContext(readFileSync("public/scripts/houseLearns.js", "utf8"), context);
        await context.window.refreshHouseLearns();
        const room = node("#houseRoom");
        expect(find(room, "poker-table")).toBeTruthy();
        expect(find(room, "poker-community").children.map(card => card.className)).toEqual(Array(5).fill("bj-card empty"));
        const seats = find(room, "house-poker-seats");
        const botCards = find(seats.children[0], "poker-hole");
        expect(botCards.children.map(card => card.className)).toEqual(["bj-card back", "bj-card back"]);
        expect(find(seats.children[1], "poker-hole").children[1].className).toBe("bj-card red");
        const pot = find(find(room, "poker-table"), "poker-chips");
        expect(pot.attributes["aria-label"]).toBe("Pot: 30 chips");
        expect(pot.children.map(stack => stack.children.map(chip => chip.className))).toEqual([
            ["poker-chip-edge chip-25", "poker-chip chip-25"], ["poker-chip-edge chip-5", "poker-chip chip-5"],
        ]);
        const playerChips = find(seats.children[1], "poker-chips");
        expect(playerChips.attributes["aria-label"]).toBe("Stack: 90 chips");
        expect(playerChips.children.map(child => child.title ?? child.textContent)).toEqual(["3 × 25", "3 × 5", "Stack 90"]);
        expect(playerChips.children.slice(0, 2).map(stack => stack.children.map(chip => chip.textContent))).toEqual([
            ["", "", "", "25"], ["", "", "", "5"],
        ]);
        const bets = seats.children.map(seat => seat.children.filter(child => child.className === "poker-chips").map(child => child.attributes["aria-label"]));
        expect(bets).toEqual([["Stack: 80 chips", "Bet: 20 chips"], ["Stack: 90 chips", "Bet: 10 chips"]]);
        const actions = find(room, "lobby-actions");
        expect(actions.children.map(child => child.textContent)).toContain("Call $10");
        // Player has 90 chips behind a 10 bet; legal raises are 40 to 100.
        const raise = find(actions, "house-raise");
        const slider = find(raise, "house-raise-slider");
        const amount = raise.children.find(child => child.tag === "input" && child.className === "search")!;
        const share = find(raise, "house-raise-share");
        const label = () => raise.children.find(child => child.tag === "button" && /^(Raise to|All-in) /.test(child.textContent) && child.className === "btn")!.textContent;
        expect([slider.attributes["aria-label"], slider.min, slider.max, slider.value, amount.value, share.textContent, label()])
            .toEqual(["Raise size, percent of your chips", "1", "100", "33", "40", "33% of your chips", "Raise to $40"]);
        const quick = find(raise, "house-raise-quick");
        expect(quick.children.map(child => child.textContent)).toEqual(["10%", "25%", "50%"]);
        quick.children[0].listeners.click();
        expect([slider.value, amount.value]).toEqual(["10", "40"]);
        quick.children[2].listeners.click();
        expect([slider.value, amount.value, share.textContent, label()]).toEqual(["50", "55", "50% of your chips", "Raise to $55"]);
        slider.value = "80";
        slider.listeners.input();
        expect([amount.value, label()]).toEqual(["82", "Raise to $82"]);
        slider.value = "100";
        slider.listeners.input();
        expect([amount.value, label()]).toEqual(["100", "All-in $100"]);
        amount.value = "70";
        amount.listeners.input();
        expect([slider.value, amount.value, share.textContent]).toEqual(["67", "70", "67% of your chips"]);
        await raise.children.find(child => child.textContent === "Raise to $70")?.listeners.click();
        expect(api).toHaveBeenCalledWith("/house-learns/match/action", expect.objectContaining({
            body: JSON.stringify({ action: "raise", amount: 70, revision: 3 }),
        }));
        const allIn = raise.children.find(child => child.textContent === "All-in $100");
        await allIn?.listeners.click();
        expect(api).toHaveBeenCalledWith("/house-learns/match/action", expect.objectContaining({
            body: JSON.stringify({ action: "raise", amount: 100, revision: 3 }),
        }));
        expect(context.sound.chips).toHaveBeenCalledWith(9);

        match.game = { ...game, stage: "between", board: [{ rank: "2", suit: "♦" }], bot: { ...game.bot, hole: [{ rank: "K", suit: "♦" }, { rank: "J", suit: "♣" }] } };
        await context.window.refreshHouseLearns();
        expect(find(find(room, "house-poker-seats").children[0], "poker-hole").children[0].className).toBe("bj-card red");
        expect(find(room, "poker-community").children[0].attributes["aria-label"]).toBe("2 ♦");
        const king = { rank: "K", suit: "♦" };
        const jack = { rank: "J", suit: "♣" };
        const board = [{ rank: "K", suit: "♠" }, { rank: "7", suit: "♥" }, { rank: "4", suit: "♣" }, { rank: "9", suit: "♠" }, { rank: "2", suit: "♦" }];
        match.game = {
            ...match.game, board, bot: { ...game.bot, hole: [king, jack] },
            showdown: {
                winner: "house",
                player: { name: "High card", description: "High card, Ace", cards: [game.player.hole[0]] },
                bot: { name: "Pair", description: "Pair of Kings", cards: [king, board[0]] },
            },
        } as typeof match.game;
        await context.window.refreshHouseLearns();
        const showdownSeats = find(room, "house-poker-seats");
        expect(showdownSeats.className).toContain("poker-showdown");
        expect(find(showdownSeats.children[0], "poker-made-hand").textContent).toBe("Pair of Kings · wins");
        expect(find(showdownSeats.children[1], "poker-made-hand").textContent).toBe("High card, Ace");
        const highlighted = (cards: Element) => cards.children.map(card => card.classList.add.mock.calls.some(([name]) => name === "winning-card"));
        expect(highlighted(find(showdownSeats.children[0], "poker-hole"))).toEqual([true, false]);
        expect(highlighted(find(showdownSeats.children[1], "poker-hole"))).toEqual([false, false]);
        expect(highlighted(find(room, "poker-community"))).toEqual([true, false, false, false, false]);
        const next = find(room, "lobby-actions").children.find(child => child.textContent === "Next hand");
        await next?.listeners.click();
        expect(api).toHaveBeenCalledWith("/house-learns/match/action", expect.objectContaining({
            body: JSON.stringify({ action: "next", revision: 3 }),
        }));

        match.status = "house";
        match.game = { ...match.game, stage: "finished", winner: "house" };
        await context.window.refreshHouseLearns();
        expect(findOptional(room, "lobby-actions")).toBeUndefined();
        expect(node("#houseStatus").textContent).toBe("");
        expect(find(room, "house-poker-seats").children[0].className).toContain("winner");
    });

    test("loads shared card rendering before both poker modes", () => {
        const html = readFileSync("public/casino.html", "utf8");
        expect(html.indexOf("/scripts/pokerCards.js")).toBeGreaterThan(-1);
        expect(html.indexOf("/scripts/pokerCards.js")).toBeLessThan(html.indexOf("/scripts/lobbies.js"));
        expect(html.indexOf("/scripts/pokerCards.js")).toBeLessThan(html.indexOf("/scripts/houseLearns.js"));
    });

    test("estimates pool prizes for different wagers and reports stale-pool uncertainty", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element("div");
        const api = vi.fn().mockResolvedValue({ match: null, stats: { pool: "100000000000", games: "0", houseWins: "0" } });
        const context = createContext({
            $: node, window: { clearTimeout: vi.fn(), setTimeout: vi.fn(), matchMedia: () => ({ matches: false }) },
            document: { createElement: (tag: string) => new Element(tag) },
            setTimeout: vi.fn(), format: (value: number) => `$${value}`, api, refreshBalance: vi.fn(), sound: { card: vi.fn() },
        });
        runInContext(readFileSync("public/scripts/pokerCards.js", "utf8"), context);
        runInContext(readFileSync("public/scripts/houseLearns.js", "utf8"), context);
        node("#houseWager").value = "100";
        await context.window.refreshHouseLearns();
        expect(node("#houseEstimate").textContent).toContain("$100,000,000 from the pool plus your $100 wager");
        expect(node("#houseEstimate").textContent).toContain("may change");
        node("#houseWager").value = "37500000000";
        node("#houseWager").listeners.input();
        expect(node("#houseEstimate").textContent).toContain("$50,000,000,000 from the pool");
        node("#houseWager").value = "75000000000";
        node("#houseWager").listeners.input();
        expect(node("#houseEstimate").textContent).toContain("$100,000,000,000 from the pool");
        node("#houseWager").value = "4503599627370496";
        node("#houseWager").listeners.input();
        expect(node("#houseEstimate").textContent).toContain("valid wager");
    });

    test("animates and sounds a newly started game without replaying on refresh", async () => {
        vi.useFakeTimers();
        try {
            const nodes: Record<string, Element> = {};
            const node = (selector: string) => nodes[selector] ??= new Element("div");
            const stats = { pool: "0", games: "0", houseWins: "0" };
            const game = {
                hand: 1, stage: "preflop", blind: 20, board: [], pot: 30,
                player: { chips: 90, bet: 10, hole: [{ rank: "A", suit: "♠" }, { rank: "Q", suit: "♥" }], currentHand: "High card" },
                bot: { chips: 80, bet: 20, hole: [] }, toCall: 10, minRaiseTo: 40, maxRaiseTo: 100, message: "Your turn.",
            };
            const match = { id: "new", revision: 0, status: "active", deadline: "2099-01-01", game };
            const api = vi.fn().mockResolvedValue({ match, stats });
            const sound = { card: vi.fn() };
            const context = createContext({
                $: node, window: { clearTimeout, setTimeout, matchMedia: () => ({ matches: false }) },
                document: { createElement: (tag: string) => new Element(tag) }, Date, setTimeout,
                format: (value: number) => `$${value}`, api, refreshBalance: vi.fn(), sound,
            });
            runInContext(readFileSync("public/scripts/pokerCards.js", "utf8"), context);
            runInContext(readFileSync("public/scripts/houseLearns.js", "utf8"), context);
            node("#houseWager").value = "100";
            await node("#housePlay").listeners.click();
            const seats = find(node("#houseRoom"), "house-poker-seats");
            const botCards = find(seats.children[0], "poker-hole").children;
            expect(botCards[0].classList.add).toHaveBeenCalledWith("poker-dealt");
            await context.window.refreshHouseLearns();
            await vi.advanceTimersByTimeAsync(500);
            expect(sound.card).toHaveBeenCalledTimes(4);
            await context.window.refreshHouseLearns();
            await vi.advanceTimersByTimeAsync(500);
            expect(sound.card).toHaveBeenCalledTimes(4);
        } finally {
            vi.useRealTimers();
        }
    });

    test("shows Prestigious thinking, polls, and plays sounds only for new house actions", async () => {
        const nodes: Record<string, Element> = {};
        const node = (selector: string) => nodes[selector] ??= new Element("div");
        const game = {
            hand: 1, stage: "flop", blind: 20, board: [{ rank: "2", suit: "♦" }, { rank: "3", suit: "♦" }, { rank: "4", suit: "♦" }], pot: 40,
            player: { chips: 4980, bet: 0, hole: [{ rank: "A", suit: "♠" }, { rank: "Q", suit: "♥" }], currentHand: "High card" },
            bot: { chips: 4980, bet: 0, hole: [] }, toCall: 0, minRaiseTo: 20, maxRaiseTo: 4980, message: "Flop.",
            winner: null, botThinking: true,
            actions: [{ seat: "house", move: "call", amount: 10, allIn: false }, { seat: "player", move: "check", amount: 0, allIn: false }],
        };
        const match = { id: "m", revision: 1, status: "active", deadline: "2099-01-01", payout: "0", unclaimed: "0", game };
        const api = vi.fn().mockResolvedValue({ match, stats: { pool: "0", games: "0", houseWins: "0" } });
        const timers: { callback: () => unknown; delay: number }[] = [];
        const window = {
            clearTimeout: vi.fn(), setTimeout: vi.fn((callback: () => unknown, delay: number) => timers.push({ callback, delay })),
            matchMedia: () => ({ matches: false }), confirm: vi.fn(),
        };
        const sound = { card: vi.fn(), chips: vi.fn(), knock: vi.fn(), fold: vi.fn() };
        const context = createContext({
            $: node, window, document: { createElement: (tag: string) => new Element(tag) },
            setTimeout: window.setTimeout, format: (value: number) => `$${value}`, api, refreshBalance: vi.fn(), sound,
        });
        runInContext(readFileSync("public/scripts/pokerCards.js", "utf8"), context);
        runInContext(readFileSync("public/scripts/houseLearns.js", "utf8"), context);
        await context.window.refreshHouseLearns();
        const room = node("#houseRoom");
        const all = (item: Element): string[] => [item.textContent, ...item.children.flatMap(all)];
        expect(all(room)).toContain("Prestigious is thinking about its move…");
        expect(all(find(room, "lobby-actions"))).not.toContain("Fold");
        expect(all(find(room, "lobby-actions"))).toContain("Forfeit match");
        expect(find(room, "house-poker-seats").children[0].className).toContain("turn");
        expect(timers.some(timer => timer.delay === 1000)).toBe(true);
        timers.filter(timer => timer.delay < 1000).forEach(timer => timer.callback());
        expect(sound.chips).not.toHaveBeenCalled();

        timers.length = 0;
        match.game = { ...game, botThinking: false, actions: [...game.actions, { seat: "house", move: "raise", amount: 40, allIn: false }] };
        await context.window.refreshHouseLearns();
        timers.filter(timer => timer.delay < 1000).forEach(timer => timer.callback());
        expect(sound.chips).toHaveBeenCalledWith(6);
        expect(sound.knock).not.toHaveBeenCalled();
        expect(all(find(room, "lobby-actions"))).toContain("Fold");

        timers.length = 0;
        await context.window.refreshHouseLearns();
        timers.filter(timer => timer.delay < 1000).forEach(timer => timer.callback());
        expect(sound.chips).toHaveBeenCalledTimes(1);
        find(room, "lobby-actions").children.find(child => child.textContent === "Fold")?.listeners.click();
        expect(sound.fold).toHaveBeenCalledTimes(1);
    });
});
