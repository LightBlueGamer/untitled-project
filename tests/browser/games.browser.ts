import { expect, test } from "./fixtures.js";

test("every casino game opens", async ({ page, settled, player }) => {
    expect(player.id).toBeTruthy();
    await page.goto("/casino");
    await expect(page.locator("#casinoBalance")).toHaveText("$50,000");
    const games = page.locator(".game-card[data-game]:visible");
    expect(await games.count()).toBeGreaterThan(3);
    for (const game of await games.all()) {
        await game.click();
        await expect(game).toHaveAttribute("aria-selected", "true");
        await settled();
    }
});

test("a Blackjack hand can be played to the end", async ({ page, player, storage }) => {
    await page.goto("/casino");
    await page.locator('[data-game="blackjack"]').click();
    await page.locator("#bjBet").fill("100");
    await page.locator("#bjDeal").click();
    const stand = page.locator("#bjStand");
    const banner = page.locator("#bjBanner");
    await expect(stand.or(banner).filter({ visible: true }).first()).toBeVisible();
    if (await stand.isVisible()) await stand.click();
    await expect(banner).toBeVisible();
    await expect(page.locator("#bjDeal")).toBeEnabled();
    const net = { win: [100, 150], loss: [-100], push: [0] };
    const outcome = (await banner.getAttribute("class"))!.split(" ")[1] as keyof typeof net;
    const saved = await storage.pool.query<{ balance: number }>("SELECT (data->>'balance')::float AS balance FROM players WHERE id=$1", [player.id]);
    expect(net[outcome]).toContain(saved.rows[0].balance - 50_000);
});

test("a practice battle can be played to the end", async ({ page, player }) => {
    test.setTimeout(90_000);
    expect(player.id).toBeTruthy();
    await page.goto("/battle");
    await page.locator("#battleStart").click();
    await expect(page.locator(".battle-board")).toBeVisible();
    const result = page.locator(".battle-result");
    const move = page.locator(".battle-buttons button:enabled").first();
    await expect(async () => {
        if (await result.isVisible()) return;
        await move.click({ timeout: 1_000 });
        expect(await result.isVisible()).toBe(true);
    }).toPass({ timeout: 80_000, intervals: [100] });
    await page.getByRole("button", { name: "Back to arena" }).click();
    await expect(page.locator("#battleStart")).toBeEnabled();
});
