import { expect, test } from "./fixtures.js";

test("pages request their data without waiting for the login check", async ({ page, settled, player }) => {
    let releaseLogin = () => {};
    const login = new Promise<void>(resolve => { releaseLogin = resolve; });
    await page.route("**/api/auth/me", async route => { await login; await route.continue(); });
    const requests: string[] = [];
    page.on("request", request => {
        const { pathname } = new URL(request.url());
        if (pathname.startsWith("/api/")) requests.push(pathname);
    });
    const profileData = ["/api/players", `/api/players/${player.id}`, `/api/players/${player.id}/net-worth`,
        `/api/companions/player/${player.id}`, `/api/items/player/${player.id}`];
    await page.goto(`/profile?id=${player.id}`);
    await expect.poll(() => profileData.filter(path => !requests.includes(path))).toEqual([]);
    releaseLogin();
    await settled();
    await expect(page.locator("#profileName")).toHaveText("Browser Tester");
    await expect(page.locator("#netWorthTotal")).toHaveText(/^\$\d/);
    await expect(page.locator("#profileTab-settings")).toBeVisible();
    for (const path of profileData) expect(requests.filter(request => request === path)).toHaveLength(1);
});

test("own profile loads each part once and refreshes with new data", async ({ page, settled, player, storage }) => {
    const requests: string[] = [];
    page.on("request", request => requests.push(new URL(request.url()).pathname));
    await page.goto("/profile");
    await settled();
    for (const path of ["/api/players", `/api/players/${player.id}`, `/api/items/player/${player.id}`]) {
        expect(requests.filter(request => request === path)).toHaveLength(1);
    }
    await storage.pool.query("INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,'potato',7)", [player.id]);
    await page.evaluate(() => (window as unknown as { refreshProfileAfterBaseTransfer: () => Promise<void> }).refreshProfileAfterBaseTransfer());
    await settled();
    await expect(page.locator("#profileItems")).toContainText("Potato");
});
