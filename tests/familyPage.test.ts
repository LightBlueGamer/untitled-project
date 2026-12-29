import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, test, vi } from "vitest";

test("family graph shows each companion and egg once while retaining all parent connections", async () => {
    const nodes: Record<string, { innerHTML: string; textContent: string; classList: { add: ReturnType<typeof vi.fn> }; addEventListener: ReturnType<typeof vi.fn> }> = {};
    for (const name of ["familyStatus", "familyTree", "familyBack", "familyTitle"]) {
        nodes[name] = { innerHTML: "", textContent: "", classList: { add: vi.fn() }, addEventListener: vi.fn() };
    }
    const member = (id: string, gender: string, fatherId: string | null = null, motherId: string | null = null) =>
        ({ id, gender, name: "Burrowbuck", fatherId, motherId,
            ...(id === "14" ? { imageUrl: "/original", thumbnailUrl: "/thumbnail" } : {}),
            ...(id === "15" ? { imageUrl: "/animated" } : {}) });
    const data = {
        root: "14",
        members: [member("14", "M"), member("15", "F"), member("74", "M", "14", "15"), member("75", "F", "14", "15")],
        eggs: [
            { id: "1", name: "Burrowbuck Egg", fatherId: "14", motherId: "15" },
            { id: "2", name: "Burrowbuck Egg", fatherId: "14", motherId: "75" },
        ],
    };
    const log = { error: vi.fn() };
    const context = createContext({
        document: { querySelector: (selector: string) => nodes[selector.slice(1)], title: "" },
        location: { search: "?id=14" }, history: { length: 1 }, URLSearchParams, setTimeout, console: log,
        fetch: vi.fn().mockResolvedValue({ ok: true, json: async () => data }),
    });
    runInContext(readFileSync("public/scripts/family.js", "utf8"), context);
    await vi.waitFor(() => expect(nodes.familyStatus.classList.add).toHaveBeenCalledWith("hidden"));
    const html = nodes.familyTree.innerHTML;
    expect(html).toContain('src="/thumbnail" data-companion-original="/original"');
    expect(html).toContain('src="/animated"');
    const image = { src: "/thumbnail", dataset: { companionOriginal: "/original" } };
    const errorHandler = nodes.familyTree.addEventListener.mock.calls.find(([event]) => event === "error")?.[1];
    expect(errorHandler).toBeDefined();
    errorHandler({ target: image });
    expect(image.src).toBe("/original");
    expect(image.dataset).toEqual({});
    errorHandler({ target: image });
    expect(log.error).toHaveBeenCalledOnce();
    for (const id of ["14", "15", "74", "75"]) {
        expect(html.match(new RegExp(`href="/family\\?id=${id}"`, "g"))).toHaveLength(1);
    }
    expect(html.match(/class="family-person family-egg"/g)).toHaveLength(2);
    for (const [parent, child] of [
        ["14", "member:74"], ["15", "member:74"], ["14", "member:75"], ["15", "member:75"],
        ["14", "egg:1"], ["15", "egg:1"], ["14", "egg:2"], ["75", "egg:2"],
    ]) {
        expect(html).toContain(`data-parent="${parent}" data-child="${child}"`);
    }
    expect(html.match(/<path /g)).toHaveLength(8);
    expect(html).toContain("parents: Father: Burrowbuck #14; Mother: Burrowbuck #75");
    expect(html).not.toContain('family-parent-labels');
    expect(html).toMatch(/class="family-person-name">Burrowbuck #14<\/span><span class="family-avatar">/);
    expect(html).toMatch(/class="family-person-name">Burrowbuck Egg<\/span><span class="family-avatar"/);
    expect(html).toContain('data-parent="14" data-child="egg:2" data-role="father"');
    expect(html).toContain('data-parent="75" data-child="egg:2" data-role="mother"');
});

test("family graph uses compact routes and separates connections from different parents", async () => {
    const nodes: Record<string, { innerHTML: string; textContent: string; classList: { add: ReturnType<typeof vi.fn> }; addEventListener: ReturnType<typeof vi.fn> }> = {};
    for (const name of ["familyStatus", "familyTree", "familyBack", "familyTitle"]) {
        nodes[name] = { innerHTML: "", textContent: "", classList: { add: vi.fn() }, addEventListener: vi.fn() };
    }
    const member = (id: string, gender: string, fatherId: string | null = null, motherId: string | null = null) =>
        ({ id, gender, name: "Burrowbuck", fatherId, motherId });
    const data = {
        root: "78",
        members: [
            member("14", "M"), member("15", "F"),
            member("74", "M", "14", "15"), member("75", "F", "14", "15"), member("76", "M", "14", "15"),
            member("77", "F", "14", "75"), member("78", "F", "76", "77"),
        ],
        eggs: [],
    };
    const context = createContext({
        document: { querySelector: (selector: string) => nodes[selector.slice(1)], title: "" },
        location: { search: "?id=78" }, history: { length: 1 }, URLSearchParams, setTimeout,
        fetch: vi.fn().mockResolvedValue({ ok: true, json: async () => data }),
    });
    runInContext(readFileSync("public/scripts/family.js", "utf8"), context);
    await vi.waitFor(() => expect(nodes.familyStatus.classList.add).toHaveBeenCalledWith("hidden"));
    const html = nodes.familyTree.innerHTML;
    const edge = (parent: string, child: string, role: string) => {
        const path = html.match(new RegExp(`<path d="([^"]+)" data-parent="${parent}" data-child="member:${child}" data-role="${role}"`));
        expect(path).not.toBeNull();
        return path![1];
    };
    const position = (id: string) => {
        const match = html.match(new RegExp(`<div class="family-node" style="left:(\\d+)px;top:(\\d+)px"><a class="[^"]+" href="/family\\?id=${id}"`));
        expect(match).not.toBeNull();
        return { x: Number(match![1]) + 52, y: Number(match![2]) };
    };
    const nameHeight = Number(html.match(/--family-name-height:(\d+)px/)?.[1]);
    expect(position("75").y - position("14").y).toBeLessThan(200);
    for (const [parent, path] of [["14", edge("14", "77", "father")], ["76", edge("76", "78", "father")], ["77", edge("77", "78", "mother")]]) {
        const parentPosition = position(parent);
        expect(path.startsWith(`M ${parentPosition.x} ${parentPosition.y + nameHeight + 78} V `)).toBe(true);
    }
    expect(edge("76", "78", "father")).toMatch(new RegExp(`H ${position("78").x + 36}$`));
    expect(edge("77", "78", "mother")).toMatch(new RegExp(`H ${position("78").x - 36}$`));
    expect(html).not.toContain('data-parent="14" data-child="member:78"');
    type Point = { x: number; y: number };
    const segments = (path: string) => {
        const result: [Point, Point][] = [];
        let current = { x: 0, y: 0 };
        for (const command of path.matchAll(/([MHV]) (\d+)(?: (\d+))?/g)) {
            const next = command[1] === "M" ? { x: Number(command[2]), y: Number(command[3]) }
                : command[1] === "H" ? { x: Number(command[2]), y: current.y }
                    : { x: current.x, y: Number(command[2]) };
            if (command[1] !== "M") result.push([current, next]);
            current = next;
        }
        return result;
    };
    const direct = segments(edge("14", "75", "father"));
    const length = direct.reduce((sum, [a, b]) => sum + Math.abs(a.x - b.x) + Math.abs(a.y - b.y), 0);
    expect(length).toBe(Math.abs(position("14").x - (position("75").x - 36))
        + position("75").y + nameHeight + 42 - (position("14").y + nameHeight + 78));
    const paths = [...html.matchAll(/<path d="([^"]+)" data-parent="([^"]+)"/g)]
        .map(match => ({ parent: match[2], segments: segments(match[1]) }));
    const intersects = ([a, b]: [Point, Point], [c, d]: [Point, Point]) =>
        Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)) <= Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x))
        && Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y)) <= Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y));
    for (const [index, path] of paths.entries()) {
        for (const other of paths.slice(index + 1).filter(candidate => candidate.parent !== path.parent)) {
            expect(path.segments.some(segment => other.segments.some(otherSegment => intersects(segment, otherSegment)))).toBe(false);
        }
    }
    const css = readFileSync("public/styles/family.css", "utf8");
    expect(css).toMatch(/\.family-edges path\[data-role="father"\]\s*\{\s*stroke:\s*#6cb4ff/);
    expect(css).toMatch(/\.family-edges path\[data-role="mother"\]\s*\{\s*stroke:\s*#ff8fc7/);
});

test("family routes favor fewer turns and can share a parent's branch", async () => {
    const nodes: Record<string, { innerHTML: string; textContent: string; classList: { add: ReturnType<typeof vi.fn> }; addEventListener: ReturnType<typeof vi.fn> }> = {};
    for (const name of ["familyStatus", "familyTree", "familyBack", "familyTitle"]) {
        nodes[name] = { innerHTML: "", textContent: "", classList: { add: vi.fn() }, addEventListener: vi.fn() };
    }
    const member = (id: string, gender: string, fatherId: string | null = null, motherId: string | null = null) =>
        ({ id, gender, name: "Buck", fatherId, motherId });
    const members = [
        member("1", "M"), member("2", "F"), member("3", "F", "1", "2"),
        member("4", "F", "1", "3"), member("5", "M", "1", "3"), member("6", "M", "1", "4"),
        member("7", "F", "1", "2"), member("8", "M", "1", "7"), member("9", "F", "8", "3"),
    ];
    const context = createContext({
        document: { querySelector: (selector: string) => nodes[selector.slice(1)], title: "" },
        location: { search: "?id=1" }, history: { length: 1 }, URLSearchParams, setTimeout,
        fetch: vi.fn().mockResolvedValue({ ok: true, json: async () => ({ root: "1", members, eggs: [] }) }),
    });
    runInContext(readFileSync("public/scripts/family.js", "utf8"), context);
    await vi.waitFor(() => expect(nodes.familyStatus.classList.add).toHaveBeenCalledWith("hidden"));
    const path = (child: string) => {
        const match = nodes.familyTree.innerHTML.match(new RegExp(`<path d="([^"]+)" data-parent="1" data-child="member:${child}"`));
        expect(match).not.toBeNull();
        return match![1];
    };
    const longRoute = path("6");
    const directions = [...longRoute.matchAll(/[HV]/g)].map(match => match[0]);
    expect(directions.slice(1).filter((direction, index) => direction !== directions[index])).toHaveLength(3);
    const branch = (value: string) => value.match(/^M (\d+) (\d+) V (\d+)/)?.slice(1).map(Number);
    const shared = branch(path("3")), other = branch(longRoute);
    expect(shared).toBeDefined();
    expect(other).toBeDefined();
    expect(shared!.slice(0, 2)).toEqual(other!.slice(0, 2));
    expect(Math.min(shared![2], other![2]) - shared![1]).toBeGreaterThan(8);
});

test("family graph renders isolated companions and handles cyclic parent data", async () => {
    const nodes: Record<string, { innerHTML: string; textContent: string; classList: { add: ReturnType<typeof vi.fn> }; addEventListener: ReturnType<typeof vi.fn> }> = {};
    for (const name of ["familyStatus", "familyTree", "familyBack", "familyTitle"]) {
        nodes[name] = { innerHTML: "", textContent: "", classList: { add: vi.fn() }, addEventListener: vi.fn() };
    }
    const data = {
        root: "1",
        members: [
            { id: "1", name: "One", gender: "M", fatherId: "2", motherId: null },
            { id: "2", name: "Two", gender: "F", fatherId: "1", motherId: null },
            { id: "3", name: "Three", gender: "M", fatherId: null, motherId: null },
        ],
        eggs: [],
    };
    const context = createContext({
        document: { querySelector: (selector: string) => nodes[selector.slice(1)], title: "" },
        location: { search: "?id=1" }, history: { length: 1 }, URLSearchParams, setTimeout,
        fetch: vi.fn().mockResolvedValue({ ok: true, json: async () => data }),
    });
    runInContext(readFileSync("public/scripts/family.js", "utf8"), context);
    await vi.waitFor(() => expect(nodes.familyStatus.classList.add).toHaveBeenCalledWith("hidden"));
    for (const id of ["1", "2", "3"]) {
        expect(nodes.familyTree.innerHTML.match(new RegExp(`href="/family\\?id=${id}"`, "g"))).toHaveLength(1);
    }
    expect(nodes.familyTree.innerHTML.match(/<path /g)).toHaveLength(2);
});
