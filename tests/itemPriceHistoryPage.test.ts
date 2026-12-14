import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

class Element {
    textContent = "";
    innerHTML = "";
    dataset: Record<string, string> = {};
    attributes: Record<string, string> = {};
    children: Element[] = [];
    disabled = false;
    hidden = false;
    matchSelector = "";
    listeners: Record<string, (event: { target: Element; clientX?: number; clientY?: number; key?: string; preventDefault?: () => void }) => void> = {};
    classList = { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() };
    setAttribute(name: string, value: string) { this.attributes[name] = value; }
    removeAttribute(name: string) { delete this.attributes[name]; }
    replaceChildren(...children: Element[]) { this.children = children; }
    append(...children: Element[]) { this.children.push(...children); }
    addEventListener(name: string, listener: (event: { target: Element; clientX?: number; clientY?: number; key?: string; preventDefault?: () => void }) => void) { this.listeners[name] = listener; }
    closest() { return this; }
    matches(selector: string) { return this.matchSelector !== "" && selector.includes(this.matchSelector); }
}

function setup(fetch: ReturnType<typeof vi.fn>) {
    const names = ["priceHistoryRanges", "priceHistorySeries", "priceHistoryStatus", "priceHistoryContent", "priceHistoryChart",
        "priceHistorySummary", "priceHistoryStart", "priceHistoryEnd", "priceHistoryTooltip"];
    const nodes = Object.fromEntries(names.map(name => [name, new Element()]));
    const marker = new Element();
    const countMarker = new Element();
    const probabilityMarker = new Element();
    Object.assign(nodes.priceHistoryChart, {
        querySelector: (selector: string) => selector === ".price-marker" ? marker
            : selector === ".circulation-marker" ? countMarker : probabilityMarker,
        getBoundingClientRect: () => ({ left: 10, top: 20, width: 760, height: 240 }),
    });
    const buttons = ["1h", "1d", "1w", "1m", "1y", "all"].map(range => {
        const button = new Element();
        button.dataset.priceRange = range;
        return button;
    });
    const ranges = Object.assign(nodes.priceHistoryRanges, {
        querySelectorAll: () => buttons,
        contains: (element: Element) => buttons.includes(element),
    });
    const seriesButtons = ["price", "circulation", "probability"].map(series => {
        const button = new Element();
        button.dataset.priceSeries = series;
        return button;
    });
    const series = Object.assign(nodes.priceHistorySeries, {
        querySelectorAll: () => seriesButtons,
        contains: (element: Element) => seriesButtons.includes(element),
    });
    const context = createContext({
        fetch, URLSearchParams, location: { search: "?key=iron_ore" },
        document: { querySelector: (selector: string) => nodes[selector.slice(1)], createElement: () => new Element() },
    });
    runInContext(readFileSync("public/scripts/item-price-history.js", "utf8"), context);
    return { nodes, buttons, seriesButtons, marker, countMarker, probabilityMarker,
        click: (index: number) => ranges.listeners.click({ target: buttons[index] }),
        selectSeries: (index: number) => series.listeners.click({ target: seriesButtons[index] }) };
}

type Sample = { at: string; price: number; gapBefore: boolean; circulation?: string | null; circulationEstimated?: boolean | null; circulationGapBefore?: boolean; probability?: number | null; probabilityGapBefore?: boolean };
const response = (range: string, samples: Sample[]) => ({
    ok: true, json: async () => ({ range, startedAt: samples[0]?.at ?? null, samples }),
});

test("highlights visible trends and filters the lines", async () => {
    const samples: Sample[] = [
        { at: "2026-01-01T00:00:00Z", price: 20, gapBefore: false, circulation: "10000000000000001", circulationEstimated: true, circulationGapBefore: false },
        { at: "2026-01-01T00:01:00Z", price: 35, gapBefore: false, circulation: "10000000000000002", circulationEstimated: false, circulationGapBefore: false },
        { at: "2026-01-01T00:02:00Z", price: 30, gapBefore: false, circulation: null, circulationEstimated: null, circulationGapBefore: true },
        { at: "2026-01-01T00:03:00Z", price: 40, gapBefore: false, circulation: "10000000000000003", circulationEstimated: false, circulationGapBefore: false },
    ];
    const { nodes, countMarker, marker, seriesButtons, selectSeries } = setup(vi.fn().mockResolvedValue(response("1d", samples)));
    await vi.waitFor(() => expect(nodes.priceHistoryChart.innerHTML).toContain('class="circulation-line"'));
    expect(seriesButtons.map(button => button.attributes["aria-pressed"])).toEqual(["true", "true", "false"]);
    expect(seriesButtons[2].hidden).toBe(true);
    expect(nodes.priceHistoryChart.innerHTML).not.toContain("circulation-estimate");
    expect(nodes.priceHistoryChart.innerHTML).not.toMatch(/class="(?:price|circulation)-point"/);
    const target = new Element();
    target.matchSelector = ".circulation-line";
    nodes.priceHistoryChart.listeners.pointermove({ target, clientX: 110, clientY: 240 });
    expect(nodes.priceHistoryTooltip.textContent).toContain("Circulation 10,000,000,000,000,001");
    expect(nodes.priceHistoryTooltip.textContent).not.toContain("estimated");
    expect(nodes.priceHistoryTooltip.textContent).toContain("Price $20");
    expect(nodes.priceHistoryTooltip.textContent).toContain(new Date(samples[0].at).toLocaleString());
    expect(nodes.priceHistoryChart.attributes["data-highlight"]).toBe("both");
    expect(countMarker.attributes.visibility).toBe("visible");
    expect(marker.attributes.visibility).toBe("visible");
    nodes.priceHistoryChart.listeners.pointermove({ target: nodes.priceHistoryChart, clientX: 297, clientY: 90 });
    expect(nodes.priceHistoryTooltip.textContent).toContain("Price $35");
    expect(nodes.priceHistoryTooltip.textContent).toContain("Circulation 10,000,000,000,000,002");
    expect(nodes.priceHistoryChart.attributes["data-highlight"]).toBe("both");
    expect(countMarker.attributes.visibility).toBe("visible");
    expect(marker.attributes.visibility).toBe("visible");
    expect(Number(marker.attributes.cx)).toBeCloseTo(100 + 560 / 3);
    expect(Number(countMarker.attributes.cx)).toBeCloseTo(100 + 560 / 3);
    expect(Number(marker.attributes.cy)).toBeCloseTo(70);
    expect(Number(countMarker.attributes.cy)).toBeCloseTo(120);
    nodes.priceHistoryChart.listeners.pointermove({ target: nodes.priceHistoryChart, clientX: 297, clientY: 25 });
    expect(nodes.priceHistoryTooltip.textContent).toContain("Price $35");
    expect(nodes.priceHistoryTooltip.textContent).toContain("Circulation 10,000,000,000,000,002");
    nodes.priceHistoryChart.listeners.pointermove({ target: nodes.priceHistoryChart, clientX: 297, clientY: 255 });
    expect(nodes.priceHistoryTooltip.textContent).toContain("Price $35");
    expect(nodes.priceHistoryTooltip.textContent).toContain("Circulation 10,000,000,000,000,002");
    nodes.priceHistoryChart.listeners.pointermove({ target: nodes.priceHistoryChart, clientX: 483, clientY: 140 });
    expect(nodes.priceHistoryTooltip.textContent).toContain("Price $30");
    expect(nodes.priceHistoryTooltip.textContent).toContain("Circulation unavailable");
    expect(marker.attributes.visibility).toBe("visible");
    expect(countMarker.attributes.visibility).toBe("hidden");
    selectSeries(0);
    expect(nodes.priceHistoryChart.attributes["data-visible"]).toBe("circulation");
    expect(seriesButtons.map(button => button.attributes["aria-pressed"])).toEqual(["false", "true", "false"]);
    expect(nodes.priceHistorySummary.textContent).toContain("Latest sampled $40");
    expect(nodes.priceHistoryChart.attributes["data-highlight"]).toBeUndefined();
    nodes.priceHistoryChart.listeners.pointermove({ target: nodes.priceHistoryChart, clientX: 297, clientY: 140 });
    expect(nodes.priceHistoryTooltip.textContent).toContain("Circulation 10,000,000,000,000,002");
    expect(nodes.priceHistoryTooltip.textContent).not.toContain("Price");
    expect(marker.attributes.visibility).toBe("hidden");
    expect(countMarker.attributes.visibility).toBe("visible");
    nodes.priceHistoryChart.listeners.pointermove({ target: nodes.priceHistoryChart, clientX: 483, clientY: 25 });
    expect(nodes.priceHistoryTooltip.textContent).toContain("Circulation unavailable");
    expect(countMarker.attributes.visibility).toBe("hidden");
    selectSeries(1);
    expect(nodes.priceHistoryChart.attributes["data-visible"]).toBe("none");
    expect(seriesButtons.map(button => button.attributes["aria-pressed"])).toEqual(["false", "false", "false"]);
    nodes.priceHistoryChart.listeners.pointermove({ target: nodes.priceHistoryChart, clientX: 297, clientY: 140 });
    expect(nodes.priceHistoryChart.attributes["data-highlight"]).toBeUndefined();
    nodes.priceHistoryChart.listeners.focus({ target: nodes.priceHistoryChart });
    expect(nodes.priceHistoryChart.attributes["data-highlight"]).toBeUndefined();
    selectSeries(0);
    expect(nodes.priceHistoryChart.attributes["data-visible"]).toBe("price");
    expect(seriesButtons.map(button => button.attributes["aria-pressed"])).toEqual(["true", "false", "false"]);
    nodes.priceHistoryChart.listeners.pointermove({ target: nodes.priceHistoryChart, clientX: 297, clientY: 90 });
    expect(nodes.priceHistoryTooltip.textContent).toContain("Price $35");
    expect(nodes.priceHistoryTooltip.textContent).not.toContain("Circulation");
    expect(marker.attributes.visibility).toBe("visible");
    expect(countMarker.attributes.visibility).toBe("hidden");
    selectSeries(1);
    expect(nodes.priceHistoryChart.attributes["data-visible"]).toBe("both");
    nodes.priceHistoryChart.listeners.focus({ target: nodes.priceHistoryChart });
    expect(marker.attributes.visibility).toBe("visible");
    expect(countMarker.attributes.visibility).toBe("visible");
    nodes.priceHistoryChart.listeners.keydown({ target: nodes.priceHistoryChart, key: "ArrowUp", preventDefault: vi.fn() });
    expect(nodes.priceHistoryTooltip.textContent).toContain("Circulation");
    nodes.priceHistoryChart.listeners.keydown({ target: nodes.priceHistoryChart, key: "ArrowLeft", preventDefault: vi.fn() });
    expect(nodes.priceHistoryTooltip.textContent).toContain("10,000,000,000,000,002");
    expect(marker.attributes.visibility).toBe("visible");
    expect(countMarker.attributes.visibility).toBe("visible");
    nodes.priceHistoryChart.listeners.pointerleave({ target: nodes.priceHistoryChart });
    expect(marker.attributes.visibility).toBe("hidden");
    expect(countMarker.attributes.visibility).toBe("hidden");
});

describe("item price history page", () => {
    test("renders values and breaks the chart line for missing samples", async () => {
        const samples = [
            { at: "2026-01-01T00:00:00Z", price: 20, gapBefore: false },
            { at: "2026-01-01T00:01:00Z", price: 25, gapBefore: false },
            { at: "2026-01-01T00:10:00Z", price: 30, gapBefore: true },
        ];
        const fetch = vi.fn().mockResolvedValue(response("1d", samples));
        const { nodes, buttons, marker } = setup(fetch);
        await vi.waitFor(() => expect(nodes.priceHistorySummary.textContent).toContain("Latest sampled $30"));
        expect(nodes.priceHistoryChart.innerHTML).toMatch(/d="M [^"]+ L [^"]+ M [^"]+"/);
        expect(nodes.priceHistorySummary.textContent).toContain("+50.00%");
        expect(nodes.priceHistoryStatus.textContent).toBe("");
        expect(buttons[1].attributes["aria-pressed"]).toBe("true");
        expect(fetch).toHaveBeenCalledWith("/api/items/iron_ore/price-history?range=1d", { cache: "no-store" });
        nodes.priceHistoryChart.listeners.pointermove({ target: nodes.priceHistoryChart, clientX: 138, clientY: 190 });
        expect(nodes.priceHistoryChart.attributes["data-highlight"]).toBe("price");
        expect(Number(marker.attributes.cx)).toBeCloseTo(100);
        expect(Number(marker.attributes.cy)).toBeCloseTo(220);
        expect(nodes.priceHistoryTooltip.textContent).toContain("$20");
        expect(nodes.priceHistoryTooltip.textContent).not.toContain("Nearest sample");
        nodes.priceHistoryChart.listeners.pointermove({ target: nodes.priceHistoryChart, clientX: 418, clientY: 90 });
        expect(nodes.priceHistoryChart.attributes["data-highlight"]).toBe("price");
        expect(nodes.priceHistoryTooltip.textContent).toContain("$25");
        expect(nodes.priceHistoryTooltip.textContent).not.toContain("Nearest sample");
        nodes.priceHistoryChart.listeners.pointermove({ target: nodes.priceHistoryChart, clientX: 166, clientY: 140 });
        expect(nodes.priceHistoryTooltip.textContent).toContain("$25");
        expect(nodes.priceHistoryTooltip.textContent).toContain(new Date(samples[1].at).toLocaleString());
        expect(marker.attributes.visibility).toBe("visible");
        nodes.priceHistoryChart.listeners.pointermove({ target: nodes.priceHistoryChart, clientX: 670, clientY: 40 });
        expect(nodes.priceHistoryTooltip.textContent).toContain("$30");
        expect(nodes.priceHistoryTooltip.textContent).toContain("Gap before this sample");
        nodes.priceHistoryChart.listeners.pointerleave({ target: nodes.priceHistoryChart });
        expect(nodes.priceHistoryTooltip.classList.add).toHaveBeenCalledWith("hidden");
        expect(marker.attributes.visibility).toBe("hidden");
        nodes.priceHistoryChart.listeners.focus({ target: nodes.priceHistoryChart });
        const preventDefault = vi.fn();
        nodes.priceHistoryChart.listeners.keydown({ target: nodes.priceHistoryChart, key: "ArrowLeft", preventDefault });
        expect(preventDefault).toHaveBeenCalled();
        expect(nodes.priceHistoryTooltip.textContent).toContain("$25");
    });

    test("ignores stale requests and handles empty data, single points and errors", async () => {
        let resolveFirst!: (value: unknown) => void;
        const fetch = vi.fn()
            .mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }))
            .mockResolvedValueOnce(response("1h", []))
            .mockResolvedValueOnce(response("1w", [{ at: "2026-01-01T00:00:00Z", price: 0, gapBefore: false }]))
            .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ error: "Database unavailable." }) });
        const { nodes, click, seriesButtons } = setup(fetch);
        click(0);
        await vi.waitFor(() => expect(nodes.priceHistoryStatus.textContent).toContain("No price history recorded"));
        resolveFirst(response("1d", [{ at: "2025-01-01T00:00:00Z", price: 100, gapBefore: false }]));
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(nodes.priceHistoryStatus.textContent).toContain("No price history recorded");
        click(2);
        await vi.waitFor(() => expect(nodes.priceHistorySummary.textContent).toContain("Not enough samples"));
        expect(nodes.priceHistoryChart.innerHTML).toContain('d="M 377.00 120.00 L 383.00 120.00"');
        expect(seriesButtons[1].disabled).toBe(true);
        nodes.priceHistoryChart.listeners.pointermove({ target: nodes.priceHistoryChart, clientX: 390, clientY: 140 });
        expect(nodes.priceHistoryTooltip.textContent).toContain("$0");
        click(3);
        expect(nodes.priceHistoryTooltip.classList.add).toHaveBeenLastCalledWith("hidden");
        await vi.waitFor(() => expect(nodes.priceHistoryStatus.textContent).toContain("Database unavailable"));
        expect(nodes.priceHistoryContent.classList.add).toHaveBeenCalledWith("hidden");
    });

    test("keeps legend choices across ranges where circulation is unavailable", async () => {
        const sample = { at: "2026-01-01T00:00:00Z", price: 20, gapBefore: false, circulation: "5", circulationEstimated: false, circulationGapBefore: false };
        const fetch = vi.fn()
            .mockResolvedValueOnce(response("1d", [sample]))
            .mockResolvedValueOnce(response("1h", [{ ...sample, circulation: null }]))
            .mockResolvedValueOnce(response("1w", [sample]));
        const { nodes, seriesButtons, click, selectSeries } = setup(fetch);
        await vi.waitFor(() => expect(nodes.priceHistoryChart.attributes["data-visible"]).toBe("both"));
        selectSeries(0);
        expect(nodes.priceHistoryChart.attributes["data-visible"]).toBe("circulation");
        click(0);
        await vi.waitFor(() => expect(nodes.priceHistoryChart.attributes["data-visible"]).toBe("none"));
        expect(seriesButtons[1].disabled).toBe(true);
        expect(nodes.priceHistorySummary.textContent).toContain("Latest sampled $20");
        click(2);
        await vi.waitFor(() => expect(nodes.priceHistoryChart.attributes["data-visible"]).toBe("circulation"));
        expect(seriesButtons[1].disabled).toBe(false);
        expect(seriesButtons.map(button => button.attributes["aria-pressed"])).toEqual(["false", "true", "false"]);
    });

    test("plots and toggles probability, preserves gaps, and supports keyboard navigation", async () => {
        const samples: Sample[] = [
            { at: "2026-01-01T00:00:00Z", price: 20, gapBefore: false, probability: 0.02, probabilityGapBefore: false },
            { at: "2026-01-01T00:01:00Z", price: 25, gapBefore: false, probability: null, probabilityGapBefore: true },
            { at: "2026-01-01T00:02:00Z", price: 30, gapBefore: false, probability: 0.04, probabilityGapBefore: true },
        ];
        const { nodes, seriesButtons, probabilityMarker, selectSeries } = setup(vi.fn().mockResolvedValue(response("1d", samples)));
        await vi.waitFor(() => expect(nodes.priceHistoryChart.innerHTML).toContain('class="probability-line"'));
        expect(seriesButtons[2].disabled).toBe(false);
        expect(seriesButtons[2].hidden).toBe(false);
        expect(nodes.priceHistoryChart.innerHTML).toMatch(/class="probability-line" d="M [^"]+ L [^"]+ M [^"]+ L [^"]+"/);
        nodes.priceHistoryChart.listeners.focus({ target: nodes.priceHistoryChart });
        nodes.priceHistoryChart.listeners.keydown({ target: nodes.priceHistoryChart, key: "ArrowUp", preventDefault: vi.fn() });
        expect(nodes.priceHistoryTooltip.textContent).toContain("Probability 4%");
        expect(probabilityMarker.attributes.visibility).toBe("visible");
        nodes.priceHistoryChart.listeners.keydown({ target: nodes.priceHistoryChart, key: "ArrowLeft", preventDefault: vi.fn() });
        expect(nodes.priceHistoryTooltip.textContent).toContain("Probability 2%");
        selectSeries(2);
        expect(nodes.priceHistoryChart.attributes["data-show-probability"]).toBe("false");
        nodes.priceHistoryChart.listeners.pointermove({ target: nodes.priceHistoryChart, clientX: 110, clientY: 100 });
        expect(nodes.priceHistoryTooltip.textContent).not.toContain("Probability");
    });

    test("disables probability when the API supports it but the item has none", async () => {
        const samples: Sample[] = [{ at: "2026-01-01T00:00:00Z", price: 20, gapBefore: false, probability: null, probabilityGapBefore: false }];
        const { seriesButtons } = setup(vi.fn().mockResolvedValue(response("1d", samples)));
        await vi.waitFor(() => expect(seriesButtons[2].disabled).toBe(true));
        expect(seriesButtons[2].hidden).toBe(false);
    });
});
