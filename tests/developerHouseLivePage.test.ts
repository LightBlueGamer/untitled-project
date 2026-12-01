import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

class Element {
    className = "";
    textContent = "";
    value = "";
    type = "";
    tabIndex = 0;
    children: Element[] = [];
    attributes: Record<string, string> = {};
    handlers: Record<string, (event: { preventDefault(): void; key?: string }) => void> = {};
    classList = { add: vi.fn(), toggle: vi.fn() };
    append(...children: Element[]) { this.children.push(...children); }
    replaceChildren(...children: Element[]) { this.children = children; }
    setAttribute(name: string, value: string) { this.attributes[name] = value; }
    addEventListener(name: string, handler: (event: { preventDefault(): void; key?: string }) => void) { this.handlers[name] = handler; }
    focus() {}
}

function texts(node: Element): string[] {
    return [node.textContent, ...node.children.flatMap(texts)];
}

describe("House Learns live developer tab", () => {
    test("renders a coherent best guess and updates it while the bot thinks", async () => {
        const nodes = new Map<string, Element>();
        const node = (selector: string) => {
            if (!nodes.has(selector)) nodes.set(selector, new Element());
            return nodes.get(selector)!;
        };
        const ace = { rank: "A", suit: "♠" };
        const king = { rank: "K", suit: "♥" };
        const queen = { rank: "Q", suit: "♦" };
        const jack = { rank: "J", suit: "♦" };
        const hidden = [{ rank: "2", suit: "♠" }, { rank: "2", suit: "♥" }];
        const flop = [{ rank: "3", suit: "♣" }, { rank: "4", suit: "♣" }, { rank: "5", suit: "♣" }];
        const trace = {
            hand: 1, street: "preflop", board: [], hole: [ace, king], shuffle: 1, remaining: 48,
            knownDiscards: [], observations: [{ street: "preflop", move: "raise", facing: true, large: true, overbet: true, speed: "fast" }], call: 10, pot: 30, potOdds: 0.25, canRaise: true,
            roll: 0.5, foldAdjustment: 0.04, decision: "call", target: null, reason: "call",
            context: { adjustment: 0, bluffChance: 0.1, foldRate: 0.2, weakRaiseRate: 0.3,
                revealedRaises: 2, weakCheckRate: 0.4, revealedChecks: 3 },
            estimate: { strength: 0.6, samples: 120, nextCards: [{ card: king, probability: 0.04 }, { card: queen, probability: 0.03 }, { card: jack, probability: 0.02 }],
                scenario: { player: [ace, king], board: [jack, queen, { rank: "8", suit: "♠" }, { rank: "6", suit: "♦" }, { rank: "9", suit: "♥" }], label: "AKo", probability: 0.001, boardPattern: "High card", boardProbability: 0.52 },
                opponentHands: [{ label: "AKo", cards: [ace, king], probability: 0.1 }],
                opponentRange: [{ label: "Two broadway cards", probability: 0.4 }] },
            plan: {
                foldRate: 0.2, callEquity: 0.64, mixed: true, mix: "trap", allInEquity: 0.9,
                notes: ["Stacks 50.0 big blinds deep: an all-in needs 90.00% equity when called."],
                best: { move: "raise", target: 60, label: "Raise to 60", ev: 12.4, matchWin: 0.53, foldChance: 0.2, equity: 0.55 },
                chosen: { move: "raise", target: 60, label: "Raise to 60", ev: 12.4, matchWin: 0.53, foldChance: 0.2, equity: 0.55 },
                options: [
                    { move: "fold", target: null, label: "Fold", ev: 0, matchWin: 0.48, foldChance: 0, equity: 0.64 },
                    { move: "call", target: null, label: "Call 10", ev: 9.2, matchWin: 0.52, foldChance: 0, equity: 0.64, future: 6.3 },
                    { move: "raise", target: 60, label: "Raise to 60", ev: 12.4, matchWin: 0.53, foldChance: 0.2, equity: 0.55 },
                ],
            },
        };
        const match = {
            id: "m", status: "active", revision: 1, shuffle: 1, remaining: 48,
            game: { hand: 1, stage: "preflop", board: [], pot: 30, message: "Your turn.",
                player: { chips: 90, bet: 10, hole: hidden }, bot: { chips: 80, bet: 20, hole: [{ rank: "6", suit: "♠" }, { rank: "7", suit: "♥" }] } },
            preview: trace as typeof trace | null,
            reasoning: [trace],
        };
        let liveBot: { revision: number; thinking: unknown; pondering: unknown } | null = null;
        const fetch = vi.fn(async (url: string) => ({
            ok: true, json: async () => url.includes("/live-bot") ? { live: structuredClone(liveBot) } : url.includes("/live") ? { match: structuredClone(match) } : {
                players: [{ id: "123", name: "<player>" }], next: null,
            },
        }));
        let tick = () => {};
        let now = 10_000;
        const advance = () => { now += 2000; tick(); };
        const window = {
            setInterval: vi.fn((callback: () => void) => { tick = callback; }),
            pokerCards: {
                face: (card: { rank: string; suit: string }) => { const result = new Element(); result.textContent = `${card.rank}${card.suit}`; return result; },
                empty: () => new Element(),
                back: () => { const result = new Element(); result.textContent = "Hidden"; return result; },
                winningCards: () => new Set(),
                chips: (amount: number, label: string) => { const result = new Element(); result.textContent = `${label} chips ${amount}`; return result; },
                highlight: (node: Element) => node,
            },
        };
        const context = createContext({
            document: { querySelector: node, createElement: () => new Element() },
            window, fetch, URLSearchParams, encodeURIComponent, Date: { now: () => now },
        });
        runInContext(readFileSync("public/scripts/developerHouseLive.js", "utf8"), context);
        const event = { preventDefault() {} };
        node("#developerTabHouseLive").handlers.click(event);
        await vi.waitFor(() => expect(node("#houseLivePlayers").children).toHaveLength(1));
        node("#houseLivePlayers").children[0].handlers.click(event);
        await vi.waitFor(() => expect(texts(node("#houseLiveGame")).some(text => text.includes("Estimated bot equity 60.00%"))).toBe(true));
        const table = () => node("#houseLiveGame").children[0];
        const latest = node("#houseLiveGame").children[1];
        expect(texts(latest)).toContain("Latest decision");
        expect(texts(latest).some(text => text.startsWith("Predicted best move: Raise to 60"))).toBe(true);
        expect(texts(table())).toContain("<player> (bot estimate)");
        expect(texts(table())).toContain("Most likely player cards (AKo): 0.10% for these exact cards");
        expect(texts(table()).some(text => text.includes("Most likely final board pattern: High card · 52.00%"))).toBe(true);
        expect(texts(table())).not.toContain("2♠");
        expect(texts(table())).not.toContain("2♥");
        const preflopBoard = table().children.find(child => child.className.includes("poker-community"))!;
        expect(preflopBoard.children.map(card => texts(card)[1])).toEqual(["J♦", "Q♦", "8♠", "6♦", "9♥"]);
        expect(texts(preflopBoard).filter(text => text === "Guess")).toHaveLength(5);
        expect(texts(table())).not.toContain("Guess 3.00%");
        expect(texts(node("#houseLiveGame"))).toContain("3.00%");
        expect(texts(node("#houseLiveGame"))).toContain("Live decision log");
        expect(texts(node("#houseLiveGame"))).toContain("Two broadway cards: 40.00%");
        expect(texts(node("#houseLiveGame")).some(text => text.startsWith("Predicted best move: Raise to 60 (estimated match-win chance 53.00%, +12 chips expected)"))).toBe(true);
        expect(texts(node("#houseLiveGame"))).toEqual(expect.arrayContaining(["Call 10", "52.00%", "+9", "Later streets", "+6", "Strategy:",
            "Stacks 50.0 big blinds deep: an all-in needs 90.00% equity when called."]));
        expect(texts(node("#houseLiveGame")).some(text => text.includes("Observed actions: preflop raise (overbet, fast)."))).toBe(true);
        expect(texts(node("#houseLiveGame")).some(text => text.startsWith("Player actions this hand: preflop overbet raise (fast)."))).toBe(true);
        expect(texts(node("#houseLiveGame")).some(text => text.includes("Played: Raise to 60 — slow-playing a strong hand (a trap)"))).toBe(true);
        expect(node("#developerTabHouseLive").attributes["aria-selected"]).toBe("true");
        expect(window.setInterval).toHaveBeenCalledWith(expect.any(Function), 200);
        expect(texts(table())).toContain("No deliberation recorded this hand yet.");
        match.revision++;
        match.game.message = "Updated.";
        match.game.stage = "flop";
        match.game.board = flop;
        trace.street = "flop";
        trace.board = flop;
        trace.estimate.scenario.board = flop.concat([queen, jack]);
        advance();
        await vi.waitFor(() => expect(texts(node("#houseLiveGame"))).toContain("Updated."));
        const board = table().children.find(child => child.className.includes("poker-community"))!;
        expect(texts(table())).toEqual(expect.arrayContaining(["Pot chips 30", "Bet chips 20", "Bet chips 10"]));
        expect(board.children).toHaveLength(5);
        expect(board.children.slice(0, 3).map(card => card.textContent)).toEqual(["3♣", "4♣", "5♣"]);
        expect(texts(board.children[3])).toEqual(expect.arrayContaining(["Q♦", "Guess"]));
        expect(texts(board.children[4])).toEqual(expect.arrayContaining(["J♦", "Guess"]));

        const scenario = trace.estimate.scenario;
        Reflect.deleteProperty(trace.estimate, "scenario");
        match.revision++;
        advance();
        await vi.waitFor(() => expect(texts(table())).toContain("No compatible board guess available. Revealed community cards are actual."));
        const legacyBoard = table().children.find(child => child.className.includes("poker-community"))!;
        expect(texts(legacyBoard)).not.toContain("Guess");
        expect(legacyBoard.children.slice(3).map(card => card.textContent)).toEqual(["", ""]);
        trace.estimate.scenario = scenario;
        match.revision++;
        advance();
        await vi.waitFor(() => expect(texts(table()).some(text => text.includes("Most likely final board pattern: High card"))).toBe(true));

        liveBot = { revision: match.revision, pondering: null, thinking: { ms: 2400, rounds: 8, simulations: 3200, pondered: 1200, votes: [
            { move: "Raise", share: 0.625, available: true }, { move: "Call", share: 0.25, available: true },
            { move: "Fold", share: 0.125, available: true }, { move: "All-in", share: 0, available: true, restricted: true }, { move: "Check", share: 0, available: false },
        ], certainty: 1.8, required: 2.5, leaning: "Raise to 60", anticipated: 40, runouts: {
            total: 3200, examples: [{ player: [ace, king], board: flop.concat(flop.slice(0, 2)), result: 0.5 }],
            bestNext: [{ card: ace, share: 0.02, equity: 0.9 }], worstNext: [{ card: king, share: 0.02, equity: 0.1 }],
            playerHands: [{ label: "AKo", cards: [ace, king], share: 0.05, equity: 0.45 }],
            prediction: { player: [queen, king], board: flop.concat([{ rank: "8", suit: "♠" }, { rank: "9", suit: "♥" }]),
                label: "KQo", probability: 0.12, boardPattern: "High card", boardProbability: 0.55 },
        } } };
        tick();
        await vi.waitFor(() => expect(texts(table())).toContain("Thinking… 2.4s · 8 rounds · 3,200 runouts · 1,200 reused from pondering · continued 40 rounds anticipated during the player's turn"));
        expect(fetch).toHaveBeenCalledWith("/api/developer/house-learns/live-bot?match=m", expect.anything());
        const moves = () => texts(table()).filter(text => /^(Raise|Call|Fold|Check|All-in) \d/.test(text));
        expect(moves()).toEqual(["Raise 62.50%", "Call 25.00%", "Fold 12.50%", "All-in 0.00%", "Check 0.00%"]);
        expect(texts(table())).toContain("Lead over runner-up: 1.8σ (needs 2.5σ)");
        expect(texts(table())).toContain("Currently favours: Raise to 60");
        expect(texts(table())).toContain("Most likely player cards (KQo): 12.00% for these exact cards");
        expect(texts(table()).some(text => text.includes("High card · 55.00%"))).toBe(true);
        const simulations = () => texts(node("#houseLiveGame").children[2]);
        expect(simulations()).toEqual(expect.arrayContaining([
            "Simulating now: 3,200 runouts, each with a player hand drawn from the predicted range and random unseen community cards",
            "AKo · 5.00% · 45.00%", "90.00% · 2.00%", "10.00% · 2.00%", "split pot",
        ]));
        const thinking = liveBot.thinking;
        if (!thinking || typeof thinking !== "object" || !("runouts" in thinking) ||
            !thinking.runouts || typeof thinking.runouts !== "object") throw new Error("Missing live runouts");
        Reflect.deleteProperty(thinking.runouts, "prediction");
        tick();
        await vi.waitFor(() => expect(texts(table())).toContain("No compatible board guess available. Revealed community cards are actual."));
        const find = (root: Element, text: string): Element | undefined =>
            root.textContent === text ? root : root.children.map(child => find(child, text)).find(Boolean);
        expect(find(table(), "All-in 0.00%")!.attributes.title).toContain("90%");
        liveBot.thinking = { ms: 3000, rounds: 10, simulations: 4000, votes: [{ move: "Fold", share: 0.6 }, { move: "Raise", share: 0.4 }] };
        tick();
        await vi.waitFor(() => expect(moves()).toEqual(["Fold 60.00%", "Raise 40.00%", "Check 0.00%", "Call 0.00%", "All-in 0.00%"]));
        expect(simulations()).toEqual([""]);

        liveBot = { revision: match.revision, thinking: null, pondering: { simulations: 4000, kept: 3000, ms: 2500, runouts: {
            total: 4000, examples: [], bestNext: [], worstNext: [], playerHands: [],
            prediction: { player: [queen, king], board: flop.concat([{ rank: "A", suit: "♣" }, { rank: "K", suit: "♣" }]),
                label: "KQo", probability: 0.12, boardPattern: "Flush", boardProbability: 0.40 },
        }, anticipations: [
            { label: "If the player checks", closes: false, rounds: 12, certainty: 3.1, leaning: "Raise",
                votes: [{ move: "Raise", share: 0.7, available: true }, { move: "Check", share: 0.3, available: true }] },
            { label: "If the player raises to 120", closes: true, rounds: 0, certainty: 0, votes: [] },
        ] } };
        tick();
        await vi.waitFor(() => expect(texts(table())).toContain("Pondering during the player's turn: 4,000 runouts simulated (3,000 kept) over 2.5s, still thinking…"));
        expect(texts(table()).some(text => text.includes("Flush · 40.00%"))).toBe(true);
        const liveBoard = table().children.find(child => child.className.includes("poker-community"))!;
        expect(texts(liveBoard.children[3])).toContain("A♣");
        expect(texts(table())).toEqual(expect.arrayContaining([
            "If the player checks:", "Raise 70.00%", "Check 30.00%", "Predicted reply: Raise · 12 rounds · lead over runner-up 3.1σ",
            "If the player raises to 120:", "The betting round would end; Prestigious decides after the next card is revealed.",
        ]));

        liveBot = { revision: match.revision + 1, thinking: null, pondering: null };
        match.game.message = "Moved on.";
        match.revision++;
        tick();
        await vi.waitFor(() => expect(texts(node("#houseLiveGame"))).toContain("Moved on."));
        liveBot = null;

        match.revision++;
        match.preview = null;
        match.game.hand = 2;
        match.game.stage = "between";
        advance();
        await vi.waitFor(() => expect(texts(table())).toContain("No estimate available"));
        expect(texts(table()).filter(text => text === "Hidden")).toHaveLength(2);
        expect(texts(table())).not.toContain("Guess");
    });
});
