import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { browserDeveloperId } from "./developer.js";
import { expect, test } from "./fixtures.js";

const noSideScroll = () => document.documentElement.scrollWidth <= document.documentElement.clientWidth;

test("a player asks for deletion, a developer accepts it, and the player changes their mind", async ({ page, browser, baseURL, settled, player, storage }) => {
    const rival = `8${Array.from({ length: 17 }, () => randomInt(10)).join("")}`;
    await storage.pool.query("INSERT INTO players (id,data) VALUES ($1,'{\"name\":\"Rival\"}')", [rival]);
    await storage.pool.query("INSERT INTO trades (id,inviter,invitee,expires_at) VALUES ($1,$2,$3,now()+interval '1 hour')", [randomUUID(), rival, player.id]);
    await page.goto("/profile?tab=settings");
    await settled();
    await page.getByRole("link", { name: "Delete account" }).click();
    await settled();
    await expect(page).toHaveURL(/\/delete-account$/);
    const checklist = page.locator("#deletionChecklist");
    await expect(checklist).toContainText("1 open trade");
    const submit = page.getByRole("button", { name: "Send deletion request" });
    await page.locator("#deletionReason").selectOption("privacy");
    await page.locator("#deletionNote").fill("Please remove everything.");
    await page.locator("#deletionUnderstood").check();
    await page.locator("#deletionConfirmation").fill("DELETE");
    await expect(submit).toBeDisabled();
    await page.screenshot({ path: test.info().outputPath("form-blocked.png"), fullPage: true });

    await storage.pool.query("UPDATE trades SET status='cancelled' WHERE invitee=$1", [player.id]);
    await page.getByRole("button", { name: "Check again" }).click();
    await expect(checklist).not.toContainText("open trade");
    await expect(submit).toBeEnabled();
    await page.locator("#deletionUnderstood").uncheck();
    await expect(submit).toBeDisabled();
    await page.locator("#deletionUnderstood").check();
    await page.locator("#deletionConfirmation").fill("delete");
    await expect(submit).toBeDisabled();
    await page.locator("#deletionConfirmation").fill("DELETE");
    expect(await page.evaluate(noSideScroll)).toBe(true);
    await page.screenshot({ path: test.info().outputPath("form-ready.png"), fullPage: true });
    await submit.click();
    await expect(page.locator("#deletionCurrentTitle")).toHaveText("Waiting for review");
    await expect(page.locator("#deletionForm")).toBeHidden();

    const session = randomBytes(32).toString("base64url");
    await storage.redis.set(`login-session:${session}`, JSON.stringify({ id: browserDeveloperId, username: "dev", displayName: "Dev" }), { EX: 600 });
    const developer = await browser.newContext({ baseURL, viewport: page.viewportSize() });
    await developer.addCookies([{ name: "ledger_session", value: session, url: baseURL! }]);
    const review = await developer.newPage();
    await review.goto("/developer");
    await review.getByRole("tab", { name: "Deletion requests" }).click();
    const card = review.locator(".deletion-request").filter({ hasText: player.id });
    await expect(card).toContainText("Please remove everything.");
    await expect(card).toContainText("Reason: Privacy");
    expect(await review.evaluate(noSideScroll)).toBe(true);
    await review.screenshot({ path: test.info().outputPath("developer.png"), fullPage: true });
    review.once("dialog", dialog => void dialog.accept());
    await card.getByRole("button", { name: "Accept: delete in 7 days" }).click();
    await expect(card.getByRole("button", { name: "Stop deletion" })).toBeVisible();
    await developer.close();

    await page.reload();
    await expect(page.locator("#deletionCurrentTitle")).toContainText("Approved: deletion on");
    await expect(page.locator("#deletionCurrentText")).toContainText(/6 days 23 hours left/);
    await page.screenshot({ path: test.info().outputPath("approved.png"), fullPage: true });
    await page.getByRole("button", { name: "Keep my account" }).click();
    await expect(page.locator("#deletionStatus")).toContainText("Your account stays as it is");
    await expect(page.locator("#deletionForm")).toBeVisible();
    const developerPage = await page.request.get("/api/developer/deletion-requests");
    expect(developerPage.status()).toBe(403);
});

test("buys a companion of a deleted account in The Mall", async ({ page, settled, player, storage }) => {
    const standIn = `deleted:${randomUUID()}`;
    await storage.pool.query("INSERT INTO players (id,data) VALUES ($1,'{\"name\":\"Deleted Player\",\"deleted\":true}')", [standIn]);
    const companions = await storage.pool.query<{ id: string }>(`INSERT INTO companion_instances (companion_key,player_id,gender,hp,dmg,def,spd,crit)
        VALUES ('sootsqueak',$1,'M',20,21,22,23,24),('coinling',$1,'F',5,6,7,8,9) RETURNING id::text`, [standIn]);
    await storage.pool.query("INSERT INTO player_companions (player_id,companion_key,quantity) VALUES ($1,'sootsqueak',1),($1,'coinling',1)", [standIn]);
    const ids = companions.rows.map(row => row.id);
    await storage.pool.query("INSERT INTO mall_companions (instance_id) SELECT unnest($1::bigint[])", [ids]);
    await page.goto("/store#mall");
    await settled();
    await page.getByRole("button", { name: "Companions", exact: true }).click();
    const listings = page.locator("#mallCompanionListings");
    const buy = listings.locator(`button[data-id="${ids[0]}"]`);
    await expect(buy).toBeVisible();
    await settled();
    expect(await page.evaluate(noSideScroll)).toBe(true);
    await page.locator("#mallPanel").screenshot({ path: test.info().outputPath("mall.png") });
    await page.locator("#mallCompanionSearch").fill("sootsq");
    await expect(listings.locator(`button[data-id="${ids[1]}"]`)).toHaveCount(0);
    page.once("dialog", dialog => void dialog.accept());
    await buy.click();
    await expect(page.locator("#mallCompanionStatus")).toContainText("is now in your collection");
    await expect(buy).toHaveCount(0);
    const owner = await storage.pool.query("SELECT player_id FROM companion_instances WHERE id=$1", [ids[0]]);
    expect(owner.rows).toEqual([{ player_id: player.id }]);
    await storage.pool.query("DELETE FROM mall_companions WHERE instance_id=$1", [ids[1]]);
});

test("privacy page explains deletion and backups", async ({ page, settled }) => {
    await page.goto("/privacy");
    await settled();
    await expect(page.getByRole("heading", { name: "Backups" })).toBeVisible();
    expect(await page.evaluate(noSideScroll)).toBe(true);
    await page.screenshot({ path: test.info().outputPath("privacy.png"), fullPage: true });
});
