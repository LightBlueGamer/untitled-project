import { expect, test } from "./fixtures.js";

test("net worth shows a chart, keeps the base private and ranks players", async ({ page, context, settled, player, storage }) => {
    await storage.pool.query("INSERT INTO player_bases (player_id,money) VALUES ($1,1234) ON CONFLICT (player_id) DO UPDATE SET money=1234", [player.id]);
    await storage.pool.query(`INSERT INTO player_daily_worth (player_id,day,wallet,items,companions,base_money,base_items,base_companions,total_experience)
        SELECT $1, (now() AT TIME ZONE 'UTC')::date - n, 40000 + 8000 * sin(n / 3.0), 2000, 1000, 1234, 0, 0, 0
        FROM generate_series(1, 30) AS n`, [player.id]);
    await page.goto("/profile");
    await settled();
    const section = page.locator("#profileNetWorth");
    await expect(section.locator("#netWorthTotal")).toHaveText(/^\$\d/);
    await expect(section).toContainText("$1,234");
    const chart = section.locator("#netWorthChart");
    await expect(chart).toBeVisible();
    await chart.focus();
    await page.keyboard.press("Home");
    await expect(section.locator("#netWorthTooltip")).toHaveText(/: \$\d/);
    await section.screenshot({ path: test.info().outputPath("net-worth.png") });

    await page.goto("/leaderboard");
    await settled();
    await page.getByRole("button", { name: "Sort by net worth" }).click();
    await expect(page.locator("th[data-sort=netWorth]")).toHaveAttribute("aria-sort", "descending");
    await expect(page.locator("#current-player-row td").nth(6)).toHaveText(/^\s*(\$\d|—)/);
    await page.screenshot({ path: test.info().outputPath("leaderboard.png") });

    await context.clearCookies();
    await page.goto(`/profile?id=${player.id}`);
    await settled();
    await expect(section.locator("#netWorthTotal")).toHaveText(/^\$\d/);
    await expect(section).not.toContainText("$1,234");
});
