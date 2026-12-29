import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";
import {
    BATTLE_RULES, companionBattleView, companionDuelView, newCompanionBattle, newCompanionDuel,
    playCompanionDuelRound, playCompanionRound,
} from "../src/game/companions/companionBattle.js";
import { versionedPicture } from "./pictureUrl.js";

class Element {
    children: Element[] = [];
    listeners: Record<string, () => unknown> = {};
    textContent = "";
    className = "";
    disabled = false;
    hidden = false;
    open = false;
    type = "";
    src = "";
    title = "";
    max = 0;
    value: string | number = 0;
    paused = true;
    currentTime = 0;
    volume = 1;
    attributes: Record<string, string> = {};
    focused = false;
    classList = {
        add: (name: string) => { this.className = `${this.className} ${name}`.trim(); },
        remove: (name: string) => { this.className = this.className.split(" ").filter(value => value !== name).join(" "); },
    };
    constructor(public tag: string) {}
    append(...children: Element[]) { this.children.push(...children); }
    replaceChildren(...children: Element[]) { this.children = children; }
    setAttribute(name: string, value: string) { this.attributes[name] = value; }
    showModal() { this.open = true; }
    close() { this.open = false; }
    focus() { this.focused = true; }
    play() { this.paused = false; return Promise.resolve(); }
    pause() { this.paused = true; }
    addEventListener(event: string, handler: () => unknown) { this.listeners[event] = handler; }
    async click() { if (!this.disabled) await this.listeners.click?.(); }
}

function find(element: Element, text: string): Element | undefined {
    if (element.textContent.includes(text)) return element;
    return element.children.map(child => find(child, text)).find(Boolean);
}

describe("companion arena page", () => {
    test("uses battle thumbnails, falls back to original artwork, and keeps variants animated", async () => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        const battle = newCompanionDuel(["sootsqueak", "mossprout~gold"], ["coinling"]);
        const match = { id: "battle-id", revision: 0, rules: BATTLE_RULES, battle: companionBattleView(battle) };
        const fetch = vi.fn(async (path: string) => {
            if (path === "/api/battles") return { ok: true, json: async () => ({ match }) };
            if (path === "/api/teams/owner") return { ok: true, json: async () => ({ members: [{ name: "Sootsqueak" }] }) };
            throw new Error(`Unexpected request: ${path}`);
        });
        const console = { error: vi.fn() };
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }), fetch, console,
            window: { confirm: () => true, setTimeout: (callback: () => void) => callback() },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        const arena = select("#battleArena");
        await vi.waitFor(() => expect(find(arena, "Round 1")).toBeDefined());
        const images = (element: Element): Element[] => [
            ...(element.tag === "img" ? [element] : []), ...element.children.flatMap(images),
        ];
        const portrait = images(arena).find(image => versionedPicture("/api/companions/thumbnail/sootsqueak?size=288").test(image.src));
        expect(portrait).toBeDefined();
        portrait!.listeners.error();
        expect(portrait!.src).toMatch(versionedPicture("/api/companions/image/sootsqueak"));
        expect(console.error).toHaveBeenCalledOnce();
        await find(arena, "Switch companion")!.click();
        expect(images(arena).some(image => versionedPicture("/api/companions/image/mossprout~gold").test(image.src))).toBe(true);
    });

    test("loads music on demand and prefers MP3 while retaining the FLAC fallback", () => {
        const html = readFileSync("public/battle.html", "utf8");
        const audio = html.match(/<audio\b[^>]*id="battleMusic"[^>]*>[\s\S]*?<\/audio>/)?.[0];
        expect(audio).toContain('preload="none"');
        expect([...audio!.matchAll(/<source\b[^>]*type="([^"]+)"/g)].map(match => match[1]))
            .toEqual(["audio/mpeg", "audio/flac"]);
    });

    test("backs off idle status polling but refreshes immediately and keeps queued polling fast", async () => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        const timers: Record<number, () => void> = {};
        const listeners: Record<string, () => void> = {};
        let now = 100_000;
        let queued = false;
        class Clock extends Date { static now() { return now; } }
        const fetch = vi.fn(async (path: string) => {
            if (path === "/api/battles") return { ok: true, json: async () => ({ match: null }) };
            if (path === "/api/teams/owner") return { ok: true, json: async () => ({ members: [{ name: "Mossprout" }] }) };
            if (path === "/api/duels/status") return { ok: true, json: async () => ({ match: null, queued, challenges: [], owed: "0" }) };
            if (path === "/api/duels/queue/join") {
                queued = true;
                return { ok: true, json: async () => ({ match: null, queued }) };
            }
            throw new Error(`Unexpected request: ${path}`);
        });
        const document = {
            querySelector: select, createElement: (tag: string) => new Element(tag), visibilityState: "visible",
            addEventListener: (name: string, handler: () => void) => { listeners[name] = handler; },
        };
        const context = createContext({
            document, Date: Clock, authReady: Promise.resolve({ user: { id: "owner" } }), fetch, console,
            window: { setInterval: (callback: () => void, delay: number) => { timers[delay] = callback; } },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        const statusCalls = () => fetch.mock.calls.filter(([path]) => path === "/api/duels/status").length;
        await vi.waitFor(() => expect(statusCalls()).toBe(1));
        now += 2_000;
        timers[2000]();
        expect(statusCalls()).toBe(1);
        now += 8_000;
        timers[2000]();
        await vi.waitFor(() => expect(statusCalls()).toBe(2));
        await new Promise(resolve => setTimeout(resolve, 0));
        listeners.visibilitychange();
        await vi.waitFor(() => expect(statusCalls()).toBe(3));
        await select("#duelQueue").click();
        await vi.waitFor(() => expect(select("#duelQueue").textContent).toBe("Leave queue"));
        await vi.waitFor(() => expect(statusCalls()).toBe(4));
        now += 2_000;
        timers[2000]();
        await vi.waitFor(() => expect(statusCalls()).toBe(5));
    });

    test("queues, locks private moves, plays the next round and reports a timeout", async () => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        select("#battleStart").disabled = true;
        const timers: Record<number, () => void> = {};
        const battle = newCompanionDuel(["mossprout", "coinling"], ["sparkit", "pebblepup"]);
        let revision = 0;
        let submitted = false;
        let opponentSubmitted = false;
        let queued = false;
        let active = false;
        let reason: string | null = null;
        const match = () => ({
            id: "duel", mode: "pvp", revision, rules: BATTLE_RULES, submitted, opponentSubmitted, wager: 0, reason,
            deadline: new Date(Date.now() + 60_000).toISOString(), serverNow: new Date().toISOString(),
            battle: companionDuelView(battle, "player", { id: "other", name: "Other" }),
        });
        const fetch = vi.fn(async (path: string, options?: { body?: string }) => {
            let data: object;
            if (path === "/api/battles") data = { match: null };
            else if (path === "/api/teams/owner") data = { members: [{ name: "Mossprout" }, { name: "Coinling" }] };
            else if (path === "/api/duels/status") data = { match: active ? match() : null, queued, challenges: [], owed: "0" };
            else if (path === "/api/duels/queue/join") { queued = true; data = { match: null, queued }; }
            else if (path === "/api/duels/duel") data = { match: match() };
            else if (path === "/api/duels/duel/action") {
                expect(JSON.parse(options!.body!)).toEqual({ move: "rest", revision: 0 });
                submitted = true;
                data = { match: match() };
            } else if (path.startsWith("/api/players/")) data = { name: path.endsWith("owner") ? "Owner" : "Other" };
            else throw new Error(`Unexpected request: ${path}`);
            return { ok: true, json: async () => data };
        });
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }), fetch, console,
            window: {
                confirm: () => true, setTimeout: (callback: () => void) => callback(),
                setInterval: (callback: () => void, delay: number) => { timers[delay] = callback; },
            },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        await vi.waitFor(() => expect(select("#battleStart").disabled).toBe(false));
        await select("#duelQueue").click();
        await vi.waitFor(() => expect(select("#duelQueue").textContent).toBe("Leave queue"));
        expect(select("#battleStart").disabled).toBe(true);
        active = true;
        queued = false;
        timers[2000]();
        const arena = select("#battleArena");
        await vi.waitFor(() => expect(find(arena, "Round 1")).toBeDefined());
        expect(find(arena, "HP hidden")).toBeDefined();
        await find(arena, "Switch companion")!.click();
        const dialog = arena.children.flatMap(function collect(element): Element[] {
            return [element, ...element.children.flatMap(collect)];
        }).find(element => element.tag === "dialog")!;
        expect(dialog.open).toBe(true);
        opponentSubmitted = true;
        timers[2000]();
        await vi.waitFor(() => expect(fetch.mock.calls.filter(([path]) => path === "/api/duels/duel").length).toBeGreaterThan(0));
        expect(dialog.open).toBe(true);
        await find(arena, "Rest ·")!.click();
        expect(find(arena, "Move locked in")).toBeDefined();
        expect(find(arena, "Rest ·")?.disabled).toBe(true);
        playCompanionDuelRound(battle, { move: "rest" }, { move: "defend" }, () => 99);
        revision++;
        submitted = opponentSubmitted = false;
        timers[2000]();
        await vi.waitFor(() => expect(find(arena, "Round 2")).toBeDefined());
        expect(find(arena, "Rest ·")?.disabled).toBe(false);
        battle.result = "loss";
        reason = "A player ran out of time.";
        active = false;
        timers[2000]();
        await vi.waitFor(() => expect(find(arena, "Defeat.")).toBeDefined());
        expect(select("#battleStatus").textContent).toContain("ran out of time");
    });

    test("creates direct challenges with a confirmed equal stake", async () => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        select("#battleStart").disabled = true;
        const confirm = vi.fn(() => true);
        const fetch = vi.fn(async (path: string, options?: { body?: string }) => {
            let data: object;
            if (path === "/api/battles") data = { match: null };
            else if (path === "/api/teams/owner") data = { members: [{ name: "Mossprout" }] };
            else if (path === "/api/duels/players?search=Other") data = { players: [{ id: "other", name: "Other" }] };
            else if (path === "/api/duels/challenges") {
                expect(JSON.parse(options!.body!)).toEqual({ opponent: "other", wager: 25 });
                data = { id: "challenge" };
            } else if (path === "/api/duels/status") data = { match: null, queued: false, challenges: [], owed: "0" };
            else throw new Error(`Unexpected request: ${path}`);
            return { ok: true, json: async () => data };
        });
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }), fetch, console,
            window: { confirm, setTimeout: (callback: () => void) => callback(), clearTimeout: () => {} },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        await vi.waitFor(() => expect(select("#battleStart").disabled).toBe(false));
        select("#duelSearch").value = "Other";
        select("#duelWager").value = 25;
        select("#duelSearch").listeners.input();
        await vi.waitFor(() => expect(select("#duelSearchResults").children).toHaveLength(1));
        const challenge = select("#duelSearchResults").children[0];
        expect(challenge.disabled).toBe(false);
        await challenge.click();
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/duels/challenges", expect.objectContaining({ method: "POST" })));
        expect(confirm).toHaveBeenCalledWith(expect.stringContaining("$25 per player"));
    });

    test("ignores outdated search results and clears suggestions when the query is cleared", async () => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        select("#battleStart").disabled = true;
        const timers = new Map<number, () => void>();
        let nextTimer = 0;
        let resolveOld!: (value: { ok: boolean; json: () => Promise<object> }) => void;
        const old = new Promise<{ ok: boolean; json: () => Promise<object> }>(resolve => { resolveOld = resolve; });
        const fetch = vi.fn(async (path: string) => {
            if (path === "/api/battles") return { ok: true, json: async () => ({ match: null }) };
            if (path === "/api/teams/owner") return { ok: true, json: async () => ({ members: [{ name: "Mossprout" }] }) };
            if (path === "/api/duels/players?search=old") return old;
            if (path === "/api/duels/players?search=123") return { ok: true, json: async () => ({ players: [{ id: "123", name: "New" }] }) };
            throw new Error(`Unexpected request: ${path}`);
        });
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }), fetch, console,
            window: {
                setTimeout: (callback: () => void) => { const id = ++nextTimer; timers.set(id, callback); return id; },
                clearTimeout: (id: number) => timers.delete(id),
            },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        await vi.waitFor(() => expect(select("#battleStart").disabled).toBe(false));
        select("#duelSearch").value = "discarded";
        select("#duelSearch").listeners.input();
        select("#duelSearch").value = "old";
        select("#duelSearch").listeners.input();
        expect(timers.size).toBe(1);
        timers.get(2)!();
        select("#duelSearch").value = "123";
        select("#duelSearch").listeners.input();
        timers.get(3)!();
        await vi.waitFor(() => expect(find(select("#duelSearchResults"), "New")).toBeDefined());
        resolveOld({ ok: true, json: async () => ({ players: [{ id: "old", name: "Old" }] }) });
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(find(select("#duelSearchResults"), "Old")).toBeUndefined();
        expect(find(select("#duelSearchResults"), "New")).toBeDefined();
        expect(fetch).not.toHaveBeenCalledWith("/api/duels/players?search=discarded", expect.anything());
        select("#duelSearch").value = "";
        select("#duelSearch").listeners.input();
        expect(select("#duelSearchResults").children).toHaveLength(0);
    });

    test("accepts an incoming bet and resumes a player battle after a refresh", async () => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        select("#battleStart").disabled = true;
        const battle = newCompanionDuel(["mossprout"], ["sparkit", "pebblepup"]);
        const match = {
            id: "duel", mode: "pvp", revision: 0, rules: BATTLE_RULES, submitted: false, opponentSubmitted: false,
            wager: 50, reason: null, deadline: new Date(Date.now() + 60_000).toISOString(), serverNow: new Date().toISOString(),
            battle: companionDuelView(battle, "player", { id: "other", name: "Other" }),
        };
        let accepted = false;
        const confirm = vi.fn(() => true);
        const fetch = vi.fn(async (path: string) => {
            let data: object;
            if (path === "/api/battles") data = { match: null };
            else if (path === "/api/teams/owner") data = { members: [{ name: "Mossprout" }] };
            else if (path === "/api/duels/status") data = {
                match: accepted ? match : null, queued: false, owed: "0",
                challenges: accepted ? [] : [{ id: "invitation", incoming: true, opponent: "Other", wager: 50 }],
            };
            else if (path === "/api/duels/challenges/invitation/accept") { accepted = true; data = { match }; }
            else if (path === "/api/duels/duel") data = { match };
            else if (path.startsWith("/api/players/")) data = { name: path.endsWith("owner") ? "Owner" : "Other" };
            else throw new Error(`Unexpected request: ${path}`);
            return { ok: true, json: async () => data };
        });
        const makeContext = (query: typeof select) => createContext({
            document: { querySelector: query, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }), fetch, console,
            window: { confirm, setInterval: () => 1 },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), makeContext(select));
        await vi.waitFor(() => expect(find(select("#duelChallenges"), "Accept")).toBeDefined());
        await find(select("#duelChallenges"), "Accept")!.click();
        await vi.waitFor(() => expect(find(select("#battleArena"), "Round 1")).toBeDefined());
        expect(confirm).toHaveBeenCalledWith(expect.stringContaining("$50 per player"));
        expect(find(select("#battleArena"), "Bet: $50 per player")).toBeDefined();
        const reloaded: Record<string, Element> = {};
        const selectReloaded = (selector: string) => reloaded[selector] ??= new Element("div");
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), makeContext(selectReloaded));
        await vi.waitFor(() => expect(find(selectReloaded("#battleArena"), "Round 1")).toBeDefined());
        expect(selectReloaded("#duelSetup").hidden).toBe(true);
    });

    test("loads a team, starts a battle and submits a move with its revision", async () => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => {
            if (!nodes[selector]) {
                nodes[selector] = new Element("div");
                if (selector === "#battleStart") nodes[selector].disabled = true;
            }
            return nodes[selector];
        };
        const battle = newCompanionBattle(["mossprout", "coinling"], () => 0);
        let revision = 0;
        const match = () => ({ id: "battle-id", revision, rules: BATTLE_RULES, battle: companionBattleView(battle) });
        const fetch = vi.fn(async (path: string, options?: { method?: string; body?: string }) => {
            let data: object;
            if (path === "/api/battles" && !options?.method) data = { match: null };
            else if (path === "/api/teams/owner") data = { members: [
                { key: "mossprout", name: "Mossprout" }, { key: "coinling", name: "Coinling" },
            ] };
            else if (path === "/api/battles/start") data = { match: match() };
            else if (path === "/api/battles/battle-id/action") {
                const body = JSON.parse(options!.body!);
                expect(body).toEqual({ move: "rest", revision: 0 });
                battle.botAction = { move: "defend" };
                playCompanionRound(battle, { move: "rest" }, () => 0);
                revision++;
                data = { match: match() };
            } else throw new Error(`Unexpected request: ${path}`);
            return { ok: true, json: async () => data };
        });
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }),
            window: { confirm: () => true, setTimeout: (callback: () => void) => callback() }, fetch, console,
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        await vi.waitFor(() => expect(select("#battleStart").disabled).toBe(false));
        expect(select("#battleTeam").textContent).toContain("Mossprout");
        await select("#battleStart").click();
        expect(find(select("#battleArena"), "Root Renewal")).toBeDefined();
        expect(find(select("#battleArena"), "Root Renewal")?.title).toContain("75% speed");
        expect(select("#battleStart").disabled).toBe(true);
        const rest = find(select("#battleArena"), "Rest ·");
        expect(rest).toBeDefined();
        await rest!.click();
        expect(find(select("#battleArena"), "Round 2")).toBeDefined();
        expect(fetch).toHaveBeenCalledWith("/api/battles/battle-id/action", expect.objectContaining({ method: "POST" }));
    });

    test("resumes a battle, disables unaffordable moves and surfaces stale-action errors", async () => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        const battle = newCompanionBattle(["mossprout"], () => 0);
        battle.player.team[0].stamina = 0;
        const match = { id: "battle-id", revision: 3, rules: BATTLE_RULES, battle: companionBattleView(battle) };
        const fetch = vi.fn(async (path: string) => {
            if (path === "/api/battles") return { ok: true, json: async () => ({ match }) };
            if (path === "/api/teams/owner") return { ok: true, json: async () => ({ members: [{ name: "Mossprout", key: "mossprout" }] }) };
            if (path === "/api/battles/battle-id/action") return { ok: false, status: 409, json: async () => ({ error: "Battle changed." }) };
            throw new Error(`Unexpected request: ${path}`);
        });
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }),
            window: { confirm: () => true, setTimeout: (callback: () => void) => callback() }, fetch, console,
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        await vi.waitFor(() => expect(find(select("#battleArena"), "Round 1")).toBeDefined());
        expect(select("#battleSoundToggle").textContent).toBe("Sound unavailable");
        expect(select("#battleSoundToggle").disabled).toBe(true);
        expect(select("#battleMusicVolume").disabled).toBe(true);
        expect(find(select("#battleArena"), "Attack ·")?.disabled).toBe(true);
        const special = find(select("#battleArena"), "Root Renewal ·");
        expect(special?.disabled).toBe(true);
        await find(select("#battleArena"), "Rest ·")!.click();
        expect(select("#battleStatus").textContent).toContain("Battle changed.");
        expect(select("#battleStatus").textContent).toContain("Refresh");
    });

    test("plays battle music only during a battle and follows the sound toggle", async () => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        const battle = newCompanionBattle(["mossprout"], max => max === 50_000 ? 63 : 0);
        const match = () => ({ id: "battle-id", revision: 0, rules: BATTLE_RULES, battle: companionBattleView(battle) });
        let started = false;
        const fetch = vi.fn(async (path: string) => {
            if (path === "/api/battles") return { ok: true, json: async () => ({ match: started && !battle.result ? match() : null }) };
            if (path === "/api/teams/owner") return { ok: true, json: async () => ({ members: [{ name: "Mossprout", key: "mossprout" }] }) };
            if (path === "/api/players/owner") return { ok: true, json: async () => ({ name: "Owner", discord: null }) };
            if (path === "/api/battles/start") {
                started = true;
                return { ok: true, json: async () => ({ match: match() }) };
            }
            if (path === "/api/battles/battle-id/action") {
                battle.result = "forfeit";
                return { ok: true, json: async () => ({ match: match() }) };
            }
            throw new Error(`Unexpected request: ${path}`);
        });
        const music = select("#battleMusic");
        const play = vi.spyOn(music, "play");
        const values = new Map<string, string>();
        const storage = {
            getItem: vi.fn((key: string) => values.get(key) ?? null),
            setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
        };
        const introNotes: { onended: (() => void) | null }[] = [];
        class Audio {
            state = "running";
            currentTime = 0;
            destination = {};
            createOscillator() {
                const oscillator = {
                    type: "", onended: null as (() => void) | null,
                    frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
                    connect: () => ({ connect: vi.fn() }), start: vi.fn(), stop: vi.fn(),
                };
                introNotes.push(oscillator);
                return oscillator;
            }
            createGain() { return { gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() } }; }
        }
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }), fetch, console, localStorage: storage,
            window: { AudioContext: Audio, confirm: () => true },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        await vi.waitFor(() => expect(select("#battleTeam").textContent).toContain("Mossprout"));
        expect(play).not.toHaveBeenCalled();
        expect(music.volume).toBe(0.14);
        const slider = select("#battleMusicVolume");
        slider.value = 65;
        slider.listeners.input();
        expect(music.volume).toBe(0.65);
        expect(select("#battleMusicVolumeValue").textContent).toBe("65%");
        expect(values.get("battleMusicVolume")).toBe("65");
        await select("#battleStart").click();
        expect(introNotes.length).toBeGreaterThan(1);
        expect(play).not.toHaveBeenCalled();
        slider.value = 60;
        slider.listeners.input();
        expect(play).not.toHaveBeenCalled();
        const introCount = introNotes.length;
        await find(select("#battleArena"), "Refresh battle")!.click();
        expect(introNotes).toHaveLength(introCount);
        expect(play).not.toHaveBeenCalled();
        introNotes.slice(0, -1).forEach(note => note.onended?.());
        expect(play).not.toHaveBeenCalled();
        introNotes.at(-1)?.onended?.();
        expect(play).toHaveBeenCalledTimes(1);
        expect(music.paused).toBe(false);
        music.currentTime = 8;
        await select("#battleSoundToggle").click();
        expect(music.paused).toBe(true);
        expect(music.currentTime).toBe(0);
        slider.value = 0;
        slider.listeners.input();
        expect(music.volume).toBe(0);
        expect(music.paused).toBe(true);
        expect(select("#battleSoundToggle").textContent).toBe("Sound off");
        await select("#battleSoundToggle").click();
        expect(play).toHaveBeenCalledTimes(2);
        expect(music.paused).toBe(false);
        expect(music.volume).toBe(0);
        slider.value = 100;
        slider.listeners.input();
        expect(music.volume).toBe(1);
        expect(values.get("battleMusicVolume")).toBe("100");
        await find(select("#battleArena"), "Forfeit battle")!.click();
        await vi.waitFor(() => expect(select("#battleStatus").textContent).toBe("Battle forfeited."));
        expect(music.paused).toBe(true);
        expect(music.currentTime).toBe(0);

        const reloadNodes: Record<string, Element> = {};
        const reloadSelect = (selector: string) => reloadNodes[selector] ??= new Element("div");
        const reloaded = createContext({
            document: { querySelector: reloadSelect, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }), fetch, console, localStorage: storage,
            window: { AudioContext: class { state = "running"; }, confirm: () => true },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), reloaded);
        expect(reloadSelect("#battleMusic").volume).toBe(1);
        expect(reloadSelect("#battleMusicVolumeValue").textContent).toBe("100%");
    });

    test("reports invalid or unsavable music volume settings", async () => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        const error = vi.fn();
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: null }), console: { error },
            localStorage: {
                getItem: (key: string) => key === "battleMusicVolume" ? "101" : null,
                setItem: () => { throw new Error("Storage unavailable"); },
            },
            window: { AudioContext: class { state = "running"; } },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        expect(select("#battleMusic").volume).toBe(0.14);
        expect(select("#battleSoundStatus").textContent).toContain("invalid");
        select("#battleMusicVolume").value = 45;
        select("#battleMusicVolume").listeners.input();
        expect(select("#battleMusic").volume).toBe(0.45);
        expect(select("#battleSoundStatus").textContent).toContain("Could not save");
        expect(error).toHaveBeenCalledTimes(2);
    });

    test.each(["mute", "forfeit"] as const)("cancels the opening cue on %s without starting stale music", async interruption => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        const battle = newCompanionBattle(["mossprout"], max => max === 50_000 ? 63 : 0);
        const match = () => ({ id: "battle-id", revision: 0, rules: BATTLE_RULES, battle: companionBattleView(battle) });
        const fetch = vi.fn(async (path: string) => {
            if (path === "/api/battles") return { ok: true, json: async () => ({ match: null }) };
            if (path === "/api/teams/owner") return { ok: true, json: async () => ({ members: [{ name: "Mossprout", key: "mossprout" }] }) };
            if (path === "/api/players/owner") return { ok: true, json: async () => ({ name: "Owner", discord: null }) };
            if (path === "/api/battles/start") return { ok: true, json: async () => ({ match: match() }) };
            if (path === "/api/battles/battle-id/action") {
                battle.result = "forfeit";
                return { ok: true, json: async () => ({ match: match() }) };
            }
            throw new Error(`Unexpected request: ${path}`);
        });
        const notes: { onended: (() => void) | null; stop: ReturnType<typeof vi.fn> }[] = [];
        class Audio {
            state = "running";
            currentTime = 0;
            destination = {};
            createOscillator() {
                const oscillator = {
                    type: "", onended: null as (() => void) | null,
                    frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
                    connect: () => ({ connect: vi.fn() }), start: vi.fn(), stop: vi.fn(),
                };
                notes.push(oscillator);
                return oscillator;
            }
            createGain() { return { gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() } }; }
        }
        const music = select("#battleMusic");
        const play = vi.spyOn(music, "play");
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }), fetch, console,
            localStorage: { getItem: () => null, setItem: vi.fn() },
            window: { AudioContext: Audio, confirm: () => true },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        await vi.waitFor(() => expect(select("#battleTeam").textContent).toContain("Mossprout"));
        await select("#battleStart").click();
        expect(notes.length).toBeGreaterThan(1);
        expect(play).not.toHaveBeenCalled();
        if (interruption === "mute") await select("#battleSoundToggle").click();
        else {
            await find(select("#battleArena"), "Forfeit battle")!.click();
            await vi.waitFor(() => expect(select("#battleStatus").textContent).toBe("Battle forfeited."));
        }
        notes.forEach(note => expect(note.stop).toHaveBeenCalledTimes(2));
        notes.forEach(note => note.onended?.());
        expect(play).not.toHaveBeenCalled();
        if (interruption === "mute") {
            await select("#battleSoundToggle").click();
            expect(play).toHaveBeenCalledTimes(1);
            expect(music.paused).toBe(false);
        }
    });

    test("waits for the audio context before playing the opening cue and theme", async () => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        const battle = newCompanionBattle(["mossprout"], max => max === 50_000 ? 63 : 0);
        const match = { id: "battle-id", revision: 0, rules: BATTLE_RULES, battle: companionBattleView(battle) };
        const fetch = vi.fn(async (path: string) => {
            if (path === "/api/battles") return { ok: true, json: async () => ({ match: null }) };
            if (path === "/api/teams/owner") return { ok: true, json: async () => ({ members: [{ name: "Mossprout", key: "mossprout" }] }) };
            if (path === "/api/players/owner") return { ok: true, json: async () => ({ name: "Owner", discord: null }) };
            if (path === "/api/battles/start") return { ok: true, json: async () => ({ match }) };
            throw new Error(`Unexpected request: ${path}`);
        });
        const notes: { onended: (() => void) | null }[] = [];
        let resume!: () => void;
        class Audio {
            state = "suspended";
            currentTime = 0;
            destination = {};
            resume() {
                return new Promise<void>(resolve => { resume = () => { this.state = "running"; resolve(); }; });
            }
            createOscillator() {
                const oscillator = {
                    type: "", onended: null as (() => void) | null,
                    frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
                    connect: () => ({ connect: vi.fn() }), start: vi.fn(), stop: vi.fn(),
                };
                notes.push(oscillator);
                return oscillator;
            }
            createGain() { return { gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() } }; }
        }
        const play = vi.spyOn(select("#battleMusic"), "play");
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }), fetch, console,
            localStorage: { getItem: () => null, setItem: vi.fn() },
            window: { AudioContext: Audio, confirm: () => true },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        await vi.waitFor(() => expect(select("#battleTeam").textContent).toContain("Mossprout"));
        await select("#battleStart").click();
        expect(notes).toHaveLength(0);
        expect(play).not.toHaveBeenCalled();
        resume();
        await vi.waitFor(() => expect(notes.length).toBeGreaterThan(1));
        expect(play).not.toHaveBeenCalled();
        notes.forEach(note => note.onended?.());
        expect(play).toHaveBeenCalledTimes(1);
    });

    test("does not play an opening cue when starting a battle fails", async () => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        const fetch = vi.fn(async (path: string) => {
            if (path === "/api/battles") return { ok: true, json: async () => ({ match: null }) };
            if (path === "/api/teams/owner") return { ok: true, json: async () => ({ members: [{ name: "Mossprout", key: "mossprout" }] }) };
            if (path === "/api/battles/start") return { ok: false, status: 503, json: async () => ({ error: "Arena unavailable." }) };
            throw new Error(`Unexpected request: ${path}`);
        });
        const createOscillator = vi.fn();
        const play = vi.spyOn(select("#battleMusic"), "play");
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }), fetch, console,
            localStorage: { getItem: () => null, setItem: vi.fn() },
            window: { AudioContext: class { state = "running"; createOscillator = createOscillator; }, confirm: () => true },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        await vi.waitFor(() => expect(select("#battleTeam").textContent).toContain("Mossprout"));
        await select("#battleStart").click();
        expect(select("#battleStatus").textContent).toContain("Arena unavailable.");
        expect(createOscillator).not.toHaveBeenCalled();
        expect(play).not.toHaveBeenCalled();
    });

    test.each(["move", "volume"] as const)("retries blocked music on the next %s interaction", async retry => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        const battle = newCompanionBattle(["mossprout"], max => max === 50_000 ? 63 : 0);
        const match = { id: "battle-id", revision: 0, rules: BATTLE_RULES, battle: companionBattleView(battle) };
        const fetch = vi.fn(async (path: string) => {
            if (path === "/api/battles") return { ok: true, json: async () => ({ match }) };
            if (path === "/api/teams/owner") return { ok: true, json: async () => ({ members: [{ name: "Mossprout", key: "mossprout" }] }) };
            if (path === "/api/players/owner") return { ok: true, json: async () => ({ name: "Owner", discord: null }) };
            if (path === "/api/battles/battle-id/action") return { ok: false, status: 409, json: async () => ({ error: "Battle changed." }) };
            throw new Error(`Unexpected request: ${path}`);
        });
        const music = select("#battleMusic");
        const play = vi.spyOn(music, "play").mockRejectedValueOnce(Object.assign(new Error("Blocked"), { name: "NotAllowedError" }));
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }), fetch,
            console: { error: vi.fn() }, localStorage: { getItem: () => "0", setItem: vi.fn() },
            window: { AudioContext: class { state = "running"; }, confirm: () => true },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        await vi.waitFor(() => expect(select("#battleSoundStatus").textContent).toContain("browser blocked"));
        expect(music.paused).toBe(true);
        if (retry === "move") await find(select("#battleArena"), "Defend")!.click();
        else {
            select("#battleMusicVolume").value = 50;
            select("#battleMusicVolume").listeners.input();
            await Promise.resolve();
        }
        expect(play).toHaveBeenCalledTimes(2);
        expect(music.paused).toBe(false);
        await vi.waitFor(() => expect(select("#battleSoundStatus").textContent).toBe(""));
    });

    test("respects saved mute and ignores a pending play rejection after muting", async () => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        const battle = newCompanionBattle(["mossprout"], max => max === 50_000 ? 63 : 0);
        const match = { id: "battle-id", revision: 0, rules: BATTLE_RULES, battle: companionBattleView(battle) };
        const fetch = vi.fn(async (path: string) => {
            if (path === "/api/battles") return { ok: true, json: async () => ({ match }) };
            if (path === "/api/teams/owner") return { ok: true, json: async () => ({ members: [{ name: "Mossprout", key: "mossprout" }] }) };
            if (path === "/api/players/owner") return { ok: true, json: async () => ({ name: "Owner", discord: null }) };
            throw new Error(`Unexpected request: ${path}`);
        });
        const music = select("#battleMusic");
        let rejectPlay!: (error: Error) => void;
        const play = vi.spyOn(music, "play").mockImplementation(() => new Promise((_, reject) => { rejectPlay = reject; }));
        const error = vi.fn();
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }), fetch,
            console: { error }, localStorage: { getItem: () => "1", setItem: vi.fn() },
            window: { AudioContext: class { state = "running"; }, confirm: () => true },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        await vi.waitFor(() => expect(find(select("#battleArena"), "Round 1")).toBeDefined());
        expect(play).not.toHaveBeenCalled();
        await select("#battleSoundToggle").click();
        expect(play).toHaveBeenCalledTimes(1);
        await select("#battleSoundToggle").click();
        rejectPlay(new Error("Playback was interrupted"));
        await Promise.resolve();
        expect(error).not.toHaveBeenCalled();
        expect(select("#battleSoundStatus").textContent).toBe("");
        expect(music.paused).toBe(true);
    });

    test("plays resolved moves in order, locks controls, and respects sound and reduced-motion settings", async () => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        const battle = newCompanionBattle(["mossprout"], max => max === 50_000 ? 63 : 0);
        battle.botAction = { move: "defend" };
        let revision = 0;
        const match = () => ({ id: "battle-id", revision, rules: BATTLE_RULES, battle: companionBattleView(battle) });
        const fetch = vi.fn(async (path: string) => {
            if (path === "/api/battles") return { ok: true, json: async () => ({ match: match() }) };
            if (path === "/api/teams/owner") return { ok: true, json: async () => ({ members: [{ name: "Mossprout", key: "mossprout" }] }) };
            if (path === "/api/players/owner") return { ok: true, json: async () => ({ name: "Owner", discord: null }) };
            if (path === "/api/battles/battle-id/action") {
                battle.botAction = { move: "defend" };
                playCompanionRound(battle, { move: "attack" }, max => max - 1);
                revision++;
                return { ok: true, json: async () => ({ match: match() }) };
            }
            throw new Error(`Unexpected request: ${path}`);
        });
        const frequencies: number[] = [];
        class Audio {
            state = "running";
            currentTime = 0;
            destination = {};
            createOscillator() {
                return {
                    type: "", frequency: { setValueAtTime: (value: number) => frequencies.push(value), exponentialRampToValueAtTime: vi.fn() },
                    connect: () => ({ connect: vi.fn() }), start: vi.fn(), stop: vi.fn(),
                };
            }
            createGain() { return { gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() } }; }
        }
        const timers: { callback: () => void; delay: number }[] = [];
        const frames: ((time: number) => void)[] = [];
        let reduced = false;
        const storage = { getItem: vi.fn(() => "0"), setItem: vi.fn() };
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }), fetch, console, localStorage: storage,
            window: {
                AudioContext: Audio, confirm: () => true,
                matchMedia: () => ({ matches: reduced }),
                setTimeout: (callback: () => void, delay: number) => timers.push({ callback, delay }),
                requestAnimationFrame: (callback: (time: number) => void) => frames.push(callback),
            },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        const arena = select("#battleArena");
        await vi.waitFor(() => expect(find(arena, "Round 1")).toBeDefined());
        select("#battleMusicVolume").value = 0;
        select("#battleMusicVolume").listeners.input();
        expect(select("#battleMusic").volume).toBe(0);
        expect(frequencies).toEqual([]);
        const pending = find(arena, "Attack ·")!.click();
        await vi.waitFor(() => expect(timers).toHaveLength(1));
        expect(select("#battleStatus").textContent).toBe("Resolving moves…");
        expect(find(arena, "Attack ·")?.disabled).toBe(true);
        expect(find(arena, "defended.")).toBeDefined();
        expect(frequencies).toEqual([310]);
        const byClass = (element: Element, className: string): Element | undefined =>
            element.className === className || element.className.startsWith(`${className} `)
                ? element : element.children.map(child => byClass(child, className)).find(Boolean);
        const enemy = byClass(arena, "battle-opponent-panel")!;
        const hp = byClass(enemy, "battle-meter battle-meter-hp")!.children[1];
        const initialHp = Number(hp.value);
        const first = timers.shift()!;
        expect(first.delay).toBe(480);
        first.callback();
        await vi.waitFor(() => expect(frequencies).toEqual([310, 230]));
        expect(hp.value).toBe(initialHp);
        expect(find(arena, "used Attack")).toBeDefined();
        const second = timers.shift()!;
        expect(second.delay).toBe(480);
        second.callback();
        await vi.waitFor(() => expect(frames).toHaveLength(1));
        frames.shift()!(0);
        expect(hp.value).toBe(initialHp);
        frames.shift()!(200);
        expect(hp.value).toBeLessThan(initialHp);
        expect(hp.value).toBeGreaterThan(battle.bot.team[0].hp);
        expect(find(arena, "Attack ·")?.disabled).toBe(true);
        frames.shift()!(400);
        await pending;
        expect(hp.value).toBe(battle.bot.team[0].hp);
        expect(hp.attributes["aria-label"]).toBe(`HP: ${battle.bot.team[0].hp} / ${battle.bot.team[0].maxHp}`);
        expect(find(arena, "Round 2")).toBeDefined();
        expect(find(arena, "Attack ·")?.disabled).toBe(false);

        await select("#battleSoundToggle").click();
        expect(storage.setItem).toHaveBeenCalledWith("casinoMuted", "1");
        expect(select("#battleSoundToggle").textContent).toBe("Sound off");
        reduced = true;
        const mutedMove = find(arena, "Attack ·")!.click();
        await vi.waitFor(() => expect(timers).toHaveLength(1));
        const mutedFirst = timers.shift()!;
        expect(mutedFirst.delay).toBe(60);
        mutedFirst.callback();
        await vi.waitFor(() => expect(timers).toHaveLength(1));
        const mutedSecond = timers.shift()!;
        expect(mutedSecond.delay).toBe(60);
        mutedSecond.callback();
        await mutedMove;
        expect(frames).toHaveLength(0);
        expect(frequencies).toEqual([310, 230]);
        expect(find(arena, "Round 3")).toBeDefined();
    });

    test("reveals an opponent only when its switch plays back", async () => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        const battle = newCompanionBattle(["mossprout", "coinling"], max => max === 50_000 ? 63 : 0);
        const match = () => ({ id: "battle-id", revision: battle.round - 1, rules: BATTLE_RULES, battle: companionBattleView(battle) });
        const fetch = vi.fn(async (path: string) => {
            if (path === "/api/battles") return { ok: true, json: async () => ({ match: match() }) };
            if (path === "/api/teams/owner") return { ok: true, json: async () => ({ members: [{ name: "Mossprout", key: "mossprout" }] }) };
            if (path === "/api/players/owner") return { ok: true, json: async () => ({ name: "Owner", discord: null }) };
            if (path === "/api/battles/battle-id/action") {
                battle.botAction = { move: "switch", slot: 1 };
                playCompanionRound(battle, { move: "rest" }, max => max - 1);
                return { ok: true, json: async () => ({ match: match() }) };
            }
            throw new Error(`Unexpected request: ${path}`);
        });
        const timers: (() => void)[] = [];
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }), fetch, console,
            window: { confirm: () => true, setTimeout: (callback: () => void) => timers.push(callback) },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        const arena = select("#battleArena");
        await vi.waitFor(() => expect(find(arena, "Round 1")).toBeDefined());
        const pending = find(arena, "Rest ·")!.click();
        await vi.waitFor(() => expect(timers).toHaveLength(1));
        expect(find(arena, "HP hidden")).toBeDefined();
        expect(find(arena, "switched to slot 2")).toBeDefined();
        timers.shift()!();
        await vi.waitFor(() => expect(timers).toHaveLength(1));
        expect(find(arena, "HP hidden")).toBeUndefined();
        expect(find(arena, battle.bot.team[1].name)).toBeDefined();
        timers.shift()!();
        await pending;
        expect(find(arena, "Round 2")).toBeDefined();
    });

    test("animates HP to zero before displaying a replacement at its own HP", async () => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        const battle = newCompanionBattle(["mossprout", "mossprout"], max => max === 50_000 ? 63 : 0);
        battle.bot.team[0].hp = 1;
        const match = () => ({ id: "battle-id", revision: battle.round - 1, rules: BATTLE_RULES, battle: companionBattleView(battle) });
        const fetch = vi.fn(async (path: string) => {
            if (path === "/api/battles") return { ok: true, json: async () => ({ match: match() }) };
            if (path === "/api/teams/owner") return { ok: true, json: async () => ({ members: [{ name: "Mossprout", key: "mossprout" }] }) };
            if (path === "/api/players/owner") return { ok: true, json: async () => ({ name: "Owner", discord: null }) };
            if (path === "/api/battles/battle-id/action") {
                battle.botAction = { move: "defend" };
                playCompanionRound(battle, { move: "attack" }, max => max - 1);
                return { ok: true, json: async () => ({ match: match() }) };
            }
            throw new Error(`Unexpected request: ${path}`);
        });
        const timers: (() => void)[] = [];
        const frames: ((time: number) => void)[] = [];
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }), fetch, console,
            window: {
                confirm: () => true,
                setTimeout: (callback: () => void) => timers.push(callback),
                requestAnimationFrame: (callback: (time: number) => void) => frames.push(callback),
            },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        const arena = select("#battleArena");
        await vi.waitFor(() => expect(find(arena, "Round 1")).toBeDefined());
        const pending = find(arena, "Attack ·")!.click();
        await vi.waitFor(() => expect(timers).toHaveLength(1));
        timers.shift()!();
        await vi.waitFor(() => expect(timers).toHaveLength(1));
        timers.shift()!();
        await vi.waitFor(() => expect(frames).toHaveLength(1));
        const byClass = (element: Element, className: string): Element | undefined =>
            element.className === className ? element : element.children.map(child => byClass(child, className)).find(Boolean);
        const enemy = byClass(arena, "battle-opponent-panel")!;
        const hp = byClass(enemy, "battle-meter battle-meter-hp")!.children[1];
        frames.shift()!(0);
        frames.shift()!(200);
        expect(hp.value).toBeGreaterThan(0);
        expect(hp.value).toBeLessThan(1);
        frames.shift()!(400);
        await vi.waitFor(() => expect(timers).toHaveLength(1));
        expect(hp.value).toBe(0);
        expect(hp.attributes["aria-label"]).toContain("HP: 0 /");
        timers.shift()!();
        await pending;
        expect(hp.value).toBe(battle.bot.team[1].hp);
        expect(hp.max).toBe(battle.bot.team[1].maxHp);
        expect(frames).toHaveLength(0);
    });

    test.each([
        ["win", false], ["loss", false], ["win", true], ["loss", true],
    ] as const)("shows a temporary %s screen after playback (muted: %s)", async (outcome, muted) => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        const battle = newCompanionBattle(["mossprout"], max => max === 50_000 ? 63 : 0);
        if (outcome === "win") battle.bot.team[0].hp = 1;
        else {
            battle.player.team[0].hp = 1;
            battle.bot.team[0].stats = { ...battle.bot.team[0].stats, SPD: 999 };
        }
        const match = () => ({ id: "battle-id", revision: battle.round - 1, rules: BATTLE_RULES, battle: companionBattleView(battle) });
        const fetch = vi.fn(async (path: string) => {
            if (path === "/api/battles") return { ok: true, json: async () => ({ match: match() }) };
            if (path === "/api/teams/owner") return { ok: true, json: async () => ({ members: [{ name: "Mossprout", key: "mossprout" }] }) };
            if (path === "/api/players/owner") return { ok: true, json: async () => ({ name: "Owner", discord: null }) };
            if (path === "/api/battles/battle-id/action") {
                battle.botAction = { move: outcome === "win" ? "defend" : "attack" };
                playCompanionRound(battle, { move: outcome === "win" ? "attack" : "rest" }, max => max - 1);
                return { ok: true, json: async () => ({ match: match() }) };
            }
            throw new Error(`Unexpected request: ${path}`);
        });
        const timers: (() => void)[] = [];
        let frame = 0;
        const frequencies: number[] = [];
        const stops: ReturnType<typeof vi.fn>[] = [];
        class Audio {
            state = "running";
            currentTime = 0;
            destination = {};
            createOscillator() {
                const stop = vi.fn();
                stops.push(stop);
                return {
                    type: "", frequency: { setValueAtTime: (value: number) => frequencies.push(value), exponentialRampToValueAtTime: vi.fn() },
                    connect: () => ({ connect: vi.fn() }), start: vi.fn(), stop,
                };
            }
            createGain() { return { gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() } }; }
        }
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }), fetch, console,
            localStorage: { getItem: (key: string) => key === "casinoMuted" && muted ? "1" : null, setItem: vi.fn() },
            window: {
                AudioContext: Audio, confirm: () => true,
                setTimeout: (callback: () => void) => timers.push(callback),
                requestAnimationFrame: (callback: (time: number) => void) => callback(frame += 500),
            },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        const arena = select("#battleArena");
        await vi.waitFor(() => expect(find(arena, "Round 1")).toBeDefined());
        const pending = find(arena, outcome === "win" ? "Attack ·" : "Rest ·")!.click();
        await vi.waitFor(() => expect(timers).toHaveLength(1));
        expect(select("#battleMusic").paused).toBe(muted);
        expect(find(arena, "Back to arena")).toBeUndefined();
        expect(frequencies).toEqual(muted ? [] : outcome === "win" ? [310] : [230]);
        timers.shift()!();
        if (outcome === "win") {
            await vi.waitFor(() => expect(timers).toHaveLength(1));
            expect(find(arena, "Back to arena")).toBeUndefined();
            expect(frequencies).toEqual(muted ? [] : [310, 230]);
            timers.shift()!();
        }
        await pending;
        expect(select("#battleMusic").paused).toBe(true);
        const resultFrequencies = frequencies.slice(outcome === "win" ? 2 : 1);
        if (muted) expect(frequencies).toEqual([]);
        else {
            expect(resultFrequencies.length).toBeGreaterThan(3);
            expect(resultFrequencies).toContain(outcome === "win" ? 1046.5 : 261.63);
        }
        if (!muted) {
            const resultStops = stops.slice(outcome === "win" ? 2 : 1);
            await select("#battleSoundToggle").click();
            resultStops.forEach(stop => expect(stop).toHaveBeenCalledTimes(2));
        }
        const title = find(arena, outcome === "win" ? "Victory!" : "Defeat.")!;
        expect(title.focused).toBe(true);
        expect(select("#battleSetup").hidden).toBe(true);
        expect(find(arena, "Round 1")).toBeUndefined();
        expect(find(arena, "no lasting injuries")).toBeDefined();

        const reloadNodes: Record<string, Element> = {};
        const reloadSelect = (selector: string) => reloadNodes[selector] ??= new Element("div");
        const reloaded = createContext({
            document: { querySelector: reloadSelect, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }), fetch, console,
            window: { confirm: () => true, setTimeout: (callback: () => void) => callback() },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), reloaded);
        await vi.waitFor(() => expect(reloadSelect("#battleTeam").textContent).toContain("Mossprout"));
        expect(reloadSelect("#battleSetup").hidden).toBe(false);
        expect(reloadSelect("#battleArena").children).toHaveLength(0);

        await find(arena, "Back to arena")!.click();
        expect(select("#battleSetup").hidden).toBe(false);
        expect(arena.children).toHaveLength(0);
        expect(select("#battleStart").focused).toBe(true);
        await select("#battleRefresh").click();
        expect(arena.children).toHaveLength(0);
    });

    test("keeps the existing draw message instead of showing a result screen", async () => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => nodes[selector] ??= new Element("div");
        const battle = newCompanionBattle(["mossprout"], max => max === 50_000 ? 63 : 0);
        battle.round = BATTLE_RULES.roundLimit;
        const match = () => ({ id: "battle-id", revision: 0, rules: BATTLE_RULES, battle: companionBattleView(battle) });
        const fetch = vi.fn(async (path: string) => {
            if (path === "/api/battles") return { ok: true, json: async () => ({ match: match() }) };
            if (path === "/api/teams/owner") return { ok: true, json: async () => ({ members: [{ name: "Mossprout", key: "mossprout" }] }) };
            if (path === "/api/players/owner") return { ok: true, json: async () => ({ name: "Owner", discord: null }) };
            if (path === "/api/battles/battle-id/action") {
                battle.botAction = { move: "defend" };
                playCompanionRound(battle, { move: "defend" }, () => 0);
                return { ok: true, json: async () => ({ match: match() }) };
            }
            throw new Error(`Unexpected request: ${path}`);
        });
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner" } }), fetch, console,
            window: { confirm: () => true, setTimeout: (callback: () => void) => callback() },
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        const arena = select("#battleArena");
        await vi.waitFor(() => expect(find(arena, "Defend")).toBeDefined());
        await find(arena, "Defend")!.click();
        expect(battle.result).toBe("draw");
        expect(select("#battleStatus").textContent).toBe("Draw.");
        expect(select("#battleSetup").hidden).toBe(false);
        expect(arena.children).toHaveLength(0);
    });

    test("shows compact opponent slots, switches through a dialog, and clears finished battles", async () => {
        const nodes: Record<string, Element> = {};
        const select = (selector: string) => {
            if (!nodes[selector]) {
                nodes[selector] = new Element("div");
                if (selector === "#battleStart") nodes[selector].disabled = true;
            }
            return nodes[selector];
        };
        const battle = newCompanionBattle(["mossprout", "coinling"], max => max === 50_000 ? 63 : 0);
        battle.opponent = { id: "other", name: "Other Player" };
        let revision = 0;
        const match = () => ({ id: "battle-id", revision, rules: BATTLE_RULES, battle: companionBattleView(battle) });
        const fetch = vi.fn(async (path: string, options?: { method?: string; body?: string }) => {
            let data: object;
            if (path === "/api/battles") data = { match: battle.result ? match() : null };
            else if (path === "/api/teams/owner") data = { members: [
                { key: "mossprout", name: "Mossprout" }, { key: "coinling", name: "Coinling" },
            ] };
            else if (path === "/api/players/owner") data = { name: "Owner", discord: { avatarUrl: "/owner.png" } };
            else if (path === "/api/players/other") data = { name: "Other Player", discord: { avatarUrl: "/other.png" } };
            else if (path === "/api/battles/start") data = { match: match() };
            else if (path === "/api/battles/battle-id/action") {
                const body = JSON.parse(options!.body!);
                expect(body.revision).toBe(revision);
                if (body.move === "switch") {
                    expect(body.slot).toBe(1);
                    battle.botAction = { move: "switch", slot: 1 };
                    playCompanionRound(battle, { move: "switch", slot: 1 }, () => 0);
                } else {
                    expect(body.move).toBe("forfeit");
                    battle.result = "forfeit";
                }
                revision++;
                data = { match: match() };
            } else throw new Error(`Unexpected request: ${path}`);
            return { ok: true, json: async () => data };
        });
        const context = createContext({
            document: { querySelector: select, createElement: (tag: string) => new Element(tag) },
            authReady: Promise.resolve({ user: { id: "owner", displayName: "Discord Owner" } }),
            window: { confirm: () => true, setTimeout: (callback: () => void) => callback() }, fetch, console,
        });
        runInContext(readFileSync("public/scripts/battle.js", "utf8"), context);
        await vi.waitFor(() => expect(select("#battleStart").disabled).toBe(false));
        expect(select("#battleArena").children).toHaveLength(0);
        await select("#battleStart").click();
        const arena = select("#battleArena");
        expect(select("#battleSetup").hidden).toBe(true);
        expect(find(arena, "Other Player")).toBeDefined();
        expect(find(arena, "Owner")).toBeDefined();
        expect(find(arena, "???")).toBeDefined();
        expect(find(arena, "HP hidden")).toBeDefined();
        const collect = (element: Element, className: string): Element[] =>
            [...(element.className === className ? [element] : []), ...element.children.flatMap(child => collect(child, className))];
        const roster = collect(arena, "battle-opponent-roster")[0];
        expect(roster.attributes["aria-label"]).toBe("Opponent team");
        expect(roster.children).toHaveLength(2);
        expect(roster.children[0].attributes["aria-label"]).toContain("active");
        expect(roster.children[0].children[0].textContent).toBe("Active");
        expect(roster.children[1].attributes["aria-label"]).toBe("Slot 2: unknown companion, HP hidden");
        expect(collect(arena, "battle-stage")).toHaveLength(0);
        expect(collect(arena, "battle-commands")).toHaveLength(1);
        expect(collect(arena, "battle-command-prompt")[0].children[0].textContent).toBe("What will\nMossprout do?");
        expect(collect(arena, "battle-buttons")[0].children.slice(-2).map(button => button.textContent))
            .toEqual(["Switch companion", "Forfeit battle"]);
        const playerPanel = collect(arena, "battle-player-panel")[0];
        const hp = collect(playerPanel, "battle-meter battle-meter-hp")[0].children[1];
        const stamina = collect(playerPanel, "battle-meter battle-meter-stamina")[0].children[1];
        expect([hp.value, hp.max, hp.attributes["aria-label"]]).toEqual([45, 45, "HP: 45 / 45"]);
        expect([stamina.value, stamina.max, stamina.attributes["aria-label"]]).toEqual([100, 100, "Stamina: 100 / 100"]);
        expect(collect(arena, "battle-avatar").every(avatar => avatar.children[0]?.tag === "img")).toBe(true);
        await find(arena, "Switch companion")!.click();
        const dialog = collect(arena, "battle-switch-dialog")[0];
        expect(dialog.open).toBe(true);
        expect(find(dialog, "DMG")).toBeDefined();
        expect(collect(dialog, "battle-meter battle-meter-hp")).toHaveLength(1);
        expect(collect(dialog, "battle-meter battle-meter-stamina")).toHaveLength(1);
        await find(dialog, "Switch to Coinling")!.click();
        await vi.waitFor(() => expect(find(arena, "Round 2")).toBeDefined());
        expect(collect(arena, "battle-command-prompt")[0].children[0].textContent).toBe("What will\nCoinling do?");
        expect(find(arena, "HP hidden")).toBeUndefined();
        const revealed = collect(arena, "battle-opponent-roster")[0].children;
        expect(revealed[1].attributes["aria-label"]).toContain(battle.bot.team[1].name);
        expect(revealed[1].attributes["aria-label"]).toContain("active");
        expect(revealed[0].attributes["aria-label"]).toContain(battle.bot.team[0].name);
        expect(revealed[0].children[0].textContent).toBe(battle.bot.team[0].name);
        expect(dialog.open).toBe(false);
        await find(arena, "Forfeit battle")!.click();
        await vi.waitFor(() => expect(select("#battleStatus").textContent).toBe("Battle forfeited."));
        expect(arena.children).toHaveLength(0);
        expect(select("#battleSetup").hidden).toBe(false);
        await select("#battleRefresh").click();
        expect(arena.children).toHaveLength(0);
    });
});
