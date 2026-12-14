import { afterEach, expect, test, vi } from "vitest";
import { createTimedCache } from "../src/core/timedCache.js";

afterEach(() => vi.restoreAllMocks());

test("bounds cache entries and coalesces slow loads", async () => {
    let now = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const cache = createTimedCache<string, number>(100, 2);
    let finish!: (value: number) => void;
    const load = vi.fn(() => new Promise<number>(resolve => { finish = resolve; }));
    const first = cache("a", load);
    now += 200;
    const concurrent = cache("a", load);
    await Promise.resolve();
    expect(load).toHaveBeenCalledOnce();
    finish(1);
    expect(await Promise.all([first, concurrent])).toEqual([1, 1]);
    expect(await cache("a", async () => 2)).toBe(2);
    await cache("b", async () => 3);
    await cache("a", async () => 4);
    await cache("c", async () => 5);
    expect(await cache("b", async () => 6)).toBe(6);
});
