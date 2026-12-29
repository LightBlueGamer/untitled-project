import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";

const notice = (page: Page) => page.locator("#scriptLoadNotice");

function watchPage(page: Page) {
    const seen = { visits: 0, reports: [] as { script: string; message: string }[] };
    page.on("request", request => {
        const { pathname } = new URL(request.url());
        if (pathname === "/profile") seen.visits += 1;
        if (pathname === "/api/client-errors") seen.reports.push(request.postDataJSON());
    });
    return seen;
}

test("a page reloads and works after one of its scripts does not load once", async ({ page, settled, player, problems }) => {
    const seen = watchPage(page);
    await page.route("**/scripts/players.js*", route => route.abort(), { times: 1 });
    await page.goto(`/profile?id=${player.id}`, { waitUntil: "commit" });
    await expect.poll(() => seen.visits).toBe(2);
    await expect(page.locator("#profileName")).toHaveText("Browser Tester");
    await settled();
    expect(seen.visits).toBe(2);
    expect(seen.reports).toEqual([expect.objectContaining({ script: "players.js", message: "players.js failed to load" })]);
    await expect(notice(page)).toHaveCount(0);
    problems.length = 0;
});

test("a page reloads only once and then asks for a refresh when a script keeps failing", async ({ page, settled, player, problems }) => {
    const seen = watchPage(page);
    await page.route("**/scripts/players.js*", route => route.abort());
    await page.goto(`/profile?id=${player.id}`, { waitUntil: "commit" });
    await expect(notice(page)).toContainText("Part of this page didn't load. Refresh to try again.");
    await settled();
    expect(seen.visits).toBe(2);
    expect(new Set(seen.reports.map(report => report.script))).toEqual(new Set(["players.js"]));
    problems.length = 0;

    await page.unroute("**/scripts/players.js*");
    await notice(page).getByRole("button", { name: "Refresh" }).click();
    await expect(page.locator("#profileName")).toHaveText("Browser Tester");
    await expect(notice(page)).toHaveCount(0);
    await settled();
    expect(seen.visits).toBe(3);
});
