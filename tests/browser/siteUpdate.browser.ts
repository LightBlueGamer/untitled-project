import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";

async function publishUpdate(page: Page) {
    await page.route("**/api/site-version*", route => route.fulfill({ json: { version: "f".repeat(64) } }), { times: 1 });
    const answered = page.waitForResponse(response => response.url().includes("/api/site-version"));
    await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await answered;
}

async function markPage(page: Page) {
    await page.evaluate(() => { document.documentElement.dataset.sameVisit = "yes"; });
}

const sameVisit = (page: Page) => page.locator("html[data-same-visit]");

test("an open page reloads when it is updated", async ({ page, settled }) => {
    await page.goto("/items");
    await settled();
    await markPage(page);
    await publishUpdate(page);
    await expect(sameVisit(page)).toHaveCount(0);
});

test("an update waits until a battle is over", async ({ page, settled, player }) => {
    expect(player.id).toBeTruthy();
    await page.goto("/battle");
    await page.locator("#battleStart").click();
    await expect(page.locator(".battle-board")).toBeVisible();
    await settled();
    await markPage(page);
    await publishUpdate(page);
    await page.waitForTimeout(500);
    await expect(sameVisit(page)).toHaveCount(1);
    page.on("dialog", dialog => void dialog.accept());
    await page.getByRole("button", { name: /forfeit/i }).click();
    await expect(page.locator(".battle-board")).toHaveCount(0);
    await publishUpdate(page);
    await page.waitForTimeout(500);
    await expect(sameVisit(page)).toHaveCount(1);
    await publishUpdate(page);
    await expect(sameVisit(page)).toHaveCount(0);
});

test("casino games hold back updates only while they are being played", async ({ page, settled, player }) => {
    expect(player.id).toBeTruthy();
    const playing = () => page.evaluate(() =>
        (window as unknown as { siteReloadGuards: (() => boolean)[] }).siteReloadGuards.map(isPlaying => isPlaying()));
    await page.goto("/casino");
    await expect(page.locator("#casinoBalance")).toHaveText("$50,000");
    await settled();
    expect(await playing()).toEqual([false, false, false, false, false]);

    await page.locator('[data-game="plinko"]').click();
    await page.locator("#plinkoAuto").click();
    expect((await playing())[0]).toBe(true);
    await page.locator("#plinkoAuto").click();
    await expect.poll(async () => (await playing())[0], { timeout: 20_000 }).toBe(false);

    await page.locator('[data-game="blackjack"]').click();
    await page.locator("#bjBet").fill("100");
    await page.locator("#bjDeal").click();
    const stand = page.locator("#bjStand");
    const banner = page.locator("#bjBanner");
    await expect(stand.or(banner).filter({ visible: true }).first()).toBeVisible();
    if (await stand.isVisible()) {
        expect((await playing())[1]).toBe(true);
        await stand.click();
    }
    await expect(banner).toBeVisible();
    await expect.poll(async () => (await playing())[1]).toBe(false);
});
