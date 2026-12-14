import { afterEach, beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../src/core/database.js", () => ({ getPool: () => ({ query: mocks.query }) }));

beforeEach(() => {
    vi.resetModules();
    mocks.query.mockReset().mockImplementation(async (sql: string) => sql.includes("FROM asset_acquisitions")
        ? { rows: [{ id: "1", name: "Player", acquired_at: new Date("2026-01-01T00:00:00Z") }] }
        : { rows: [{ id: "1", name: "Player", quantity: "3" }] });
});
afterEach(() => vi.restoreAllMocks());

test("coalesces highlights, shares companion variants and refreshes after five seconds", async () => {
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const { getCachedAssetHighlights } = await import("../src/game/players/assetHighlights.js");
    const [normal, variant] = await Promise.all([
        getCachedAssetHighlights("companion", "mossprout"),
        getCachedAssetHighlights("companion", "mossprout~gold"),
    ]);
    expect(variant).toEqual(normal);
    expect(normal.top?.quantity).toBe("3");
    expect(mocks.query).toHaveBeenCalledTimes(2);
    now += 4_999;
    await getCachedAssetHighlights("companion", "mossprout~silver");
    expect(mocks.query).toHaveBeenCalledTimes(2);
    now++;
    await getCachedAssetHighlights("companion", "mossprout");
    expect(mocks.query).toHaveBeenCalledTimes(4);
    await getCachedAssetHighlights("item", "wild_berries");
    expect(mocks.query).toHaveBeenCalledTimes(6);
});

test("failed highlight queries are not cached", async () => {
    const query = mocks.query.getMockImplementation()!;
    let failed = false;
    mocks.query.mockImplementation(async (sql: string) => {
        if (!failed) {
            failed = true;
            throw new Error("database unavailable");
        }
        return query(sql);
    });
    const { getCachedAssetHighlights } = await import("../src/game/players/assetHighlights.js");
    await expect(getCachedAssetHighlights("item", "wild_berries")).rejects.toThrow("database unavailable");
    expect((await getCachedAssetHighlights("item", "wild_berries")).top?.quantity).toBe("3");
    expect(mocks.query).toHaveBeenCalledTimes(4);
});
