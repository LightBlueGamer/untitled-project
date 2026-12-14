import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

class Element {
    className = "";
    textContent = "";
    src = "";
    href = "";
    alt = "";
    title = "";
    disabled = false;
    children: Element[] = [];
    parent?: Element;
    events = new Map<string, () => void>();
    attributes = new Map<string, string>();
    constructor(public tagName: string) {}
    append(...children: Element[]) {
        for (const child of children) child.parent = this;
        this.children.push(...children);
    }
    replaceChildren(...children: Element[]) { this.children = []; this.append(...children); }
    addEventListener(name: string, handler: () => void) { this.events.set(name, handler); }
    setAttribute(name: string, value: string) { this.attributes.set(name, value); }
    remove() {
        if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
    }
}

function setup(data: object, ok = true) {
    const nodes = new Map(["creditsPeople", "creditsStatus", "creditsArtStatus", "creditsArtTop", "creditsArtLeft", "creditsArtRight", "creditsArtBottom", "creditsShuffle"]
        .map(id => [`#${id}`, new Element("div")]));
    const random = vi.fn(() => 0);
    const math = Object.create(Math) as Math;
    math.random = random;
    const fetch = vi.fn().mockResolvedValue({ ok, status: ok ? 200 : 500, json: async () => data });
    const context = createContext({
        document: { querySelector: (selector: string) => nodes.get(selector), createElement: (tag: string) => new Element(tag) },
        fetch, Math: math,
    });
    runInContext(readFileSync("public/scripts/credits.js", "utf8"), context);
    return { nodes, random, fetch };
}

describe("credits page", () => {
    test("renders profiles and shuffles unique artwork around the cards", async () => {
        const artwork = Array.from({ length: 20 }, (_, index) =>
            ({ name: `Art ${index}`, imageUrl: `/image/${index}`, href: `/companion?key=${index}` }));
        const { nodes, random, fetch } = setup({
            people: [
                { role: "Developer", configured: true, profile: { username: "alice", displayName: "Alice", avatarUrl: "/avatar" }, profileUrl: "/profile?id=123456789012345678" },
                { role: "Artist", configured: true, profile: null, profileUrl: "/profile?id=234567890123456789" },
            ],
            artwork,
        });
        await vi.waitFor(() => expect(nodes.get("#creditsPeople")!.children).toHaveLength(2));
        expect(fetch).toHaveBeenCalledWith("/api/credits", { cache: "no-store" });
        const cards = nodes.get("#creditsPeople")!.children;
        expect(cards[0].children[0].textContent).toBe("Developer");
        expect(cards[0].children[1].children[0].children[0].src)
            .toBe("/api/credits/developer-badge");
        expect(cards[0].children[1].children[1].children.map(child => child.textContent)).toEqual(["Alice", "@alice"]);
        expect(cards[0].children[2].href).toBe("/profile?id=123456789012345678");
        expect(cards[1].children[2].href).toBe("/profile?id=234567890123456789");
        expect(cards[1].children[1].children[1].children.map(child => child.textContent))
            .toEqual(["Lexi", "Discord profile could not be loaded."]);
        expect(cards[1].children[1].children[0].children[0].src)
            .toBe("/api/credits/artist-badge");
        const avatar = cards[0].children[1].children[0];
        expect(avatar.children).toHaveLength(1);
        expect(avatar.children[0].src).toBe("/api/credits/developer-badge");

        const top = nodes.get("#creditsArtTop")!;
        const left = nodes.get("#creditsArtLeft")!;
        const right = nodes.get("#creditsArtRight")!;
        const bottom = nodes.get("#creditsArtBottom")!;
        expect([top, left, right, bottom].map(gallery => gallery.children.length)).toEqual([6, 2, 2, 6]);
        const images = () => [top, left, right, bottom].flatMap(gallery => gallery.children.map(link => link.children[0].src));
        const original = images();
        expect(new Set(original).size).toBe(16);
        random.mockReturnValue(0.99);
        nodes.get("#creditsShuffle")!.events.get("click")!();
        expect(images()).not.toEqual(original);
        expect(new Set(images()).size).toBe(16);
        top.children[0].children[0].events.get("error")!();
        expect(top.children).toHaveLength(5);
        expect(nodes.get("#creditsArtStatus")!.textContent).toBe("Some artwork could not be loaded.");
    });

    test("uses Lexi rather than the Discord display name and never links to Discord", async () => {
        const { nodes } = setup({
            people: [{ role: "Artist", configured: true, profile: { username: "artist", displayName: "Discord Name", avatarUrl: "/avatar" }, profileUrl: "https://discord.com/users/123" }],
            artwork: [],
        });
        await vi.waitFor(() => expect(nodes.get("#creditsPeople")!.children).toHaveLength(1));
        const card = nodes.get("#creditsPeople")!.children[0];
        expect(card.children[1].children[1].children.map(child => child.textContent)).toEqual(["Lexi", "@artist"]);
        expect(card.children[1].children[0].children[0].src)
            .toBe("/api/credits/artist-badge");
        expect(card.children).toHaveLength(2);
        expect(nodes.get("#creditsArtStatus")!.textContent).toBe("No companion artwork is available yet.");
        expect(nodes.get("#creditsShuffle")!.disabled).toBe(true);
    });

    test("spreads a small artwork collection across the visible galleries", async () => {
        const artwork = Array.from({ length: 4 }, (_, index) =>
            ({ name: `Art ${index}`, imageUrl: `/image/${index}`, href: "/companion" }));
        const { nodes } = setup({ people: [], artwork });
        await vi.waitFor(() => expect(nodes.get("#creditsArtBottom")!.children).toHaveLength(2));
        expect(nodes.get("#creditsArtTop")!.children).toHaveLength(2);
        expect(nodes.get("#creditsShuffle")!.disabled).toBe(false);
    });

    test("reports an unavailable credits endpoint", async () => {
        const { nodes } = setup({ error: "Please try again." }, false);
        await vi.waitFor(() => expect(nodes.get("#creditsStatus")!.textContent).toBe("Could not load credits. Please try again."));
        expect(nodes.get("#creditsPeople")!.children).toHaveLength(0);
    });
});
