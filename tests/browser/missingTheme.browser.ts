import { expect, test } from "./fixtures.js";

test("the site menu works when the theme script does not load", async ({ page, settled, player }) => {
    await page.route("**/scripts/theme.js*", route => route.abort());
    await page.goto("/companion?key=sootsqueak");
    await settled();
    expect(player.id).toBeTruthy();
    await expect(page.locator("#wikiAbilityDescription")).not.toBeEmpty();
    await page.locator("#accountMenuToggle").click();
    await expect(page.locator("#accountMenuPanel")).toBeVisible();
    await page.locator("#themeToggle").click();
});
