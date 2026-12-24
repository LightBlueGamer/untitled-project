import { expect, test } from "./fixtures.js";

test("anonymous mode hides the Discord username from other players", async ({ page, browser, baseURL, settled, player, storage }) => {
    await storage.pool.query("UPDATE players SET data = data || '{\"name\":\"browser-tester\"}' WHERE id = $1", [player.id]);
    await page.goto("/profile");
    await settled();
    await page.locator("#profileHeaderPrimary").click();
    const toggle = page.locator("#anonymousMode");
    await toggle.check();
    await expect(page.locator("#anonymousModeStatus")).toContainText("Other players see you as “Anonymous”");
    await expect(page.locator("#profileName")).toHaveText("Anonymous");
    await page.screenshot({ path: test.info().outputPath("settings.png") });

    const visitor = await browser.newPage({ baseURL });
    await visitor.goto(`/profile?id=${player.id}`);
    await expect(visitor.locator("#profileName")).toHaveText("Anonymous");
    await expect(visitor.locator("#profileUsername")).toHaveText("Discord username hidden");
    await expect(visitor.locator("body")).not.toContainText("browser-tester");
    await visitor.close();

    await toggle.uncheck();
    await expect(page.locator("#anonymousModeStatus")).toContainText("Anonymous mode is off");
    await expect(page.locator("#profileName")).toHaveText("browser-tester");
});
