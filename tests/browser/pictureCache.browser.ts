import { expect, test } from "./fixtures.js";

test("companion pictures are not requested again on the next visit", async ({ page, settled }) => {
    const downloads = () => page.evaluate(() => (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
        .filter(entry => /\/api\/companions\/(image|thumbnail)\//.test(entry.name))
        .map(entry => entry.transferSize));
    await page.goto("/companion?key=coinling");
    await settled();
    expect((await downloads()).some(size => size > 0)).toBe(true);
    await page.goto("/items");
    await settled();
    await page.goto("/companion?key=coinling");
    await settled();
    const again = await downloads();
    expect(again.length).toBeGreaterThan(0);
    expect(again.every(size => size === 0)).toBe(true);
});
