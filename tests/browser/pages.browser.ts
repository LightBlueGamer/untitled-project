import { readdirSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";

const loginPages = new Set(["battle", "casino", "delete-account", "notifications", "skills", "trade"]);
const queries: Record<string, string> = { companion: "?key=sootsqueak", item: "?key=potato" };
const pages = readdirSync("public").filter(file => file.endsWith(".html")).map(file => file.slice(0, -5));

async function openPage(page: Page, settled: () => Promise<void>, name: string, query = queries[name] ?? "") {
    const path = name === "index" ? "/" : `/${name}`;
    const response = await page.goto(`${path}${query}`);
    expect(response?.status()).toBe(200);
    expect(new URL(page.url()).pathname).toBe(path);
    await expect(page.locator("#siteHeader").getByRole("link", { name: /^Prestigious/ })).toBeVisible();
    await settled();
    expect(await page.locator(".hidden").evaluateAll(elements => elements
        .filter(element => getComputedStyle(element).display !== "none").map(element => element.outerHTML.slice(0, 120)))).toEqual([]);
    expect(await page.evaluate(() => [...document.images]
        .filter(image => image.complete && image.currentSrc && !image.naturalWidth).map(image => image.currentSrc))).toEqual([]);
}

for (const name of pages) {
    if (!loginPages.has(name)) {
        test(`${name} opens signed out`, async ({ page, settled }) => {
            await openPage(page, settled, name);
        });
    }

    test(`${name} opens signed in`, async ({ page, settled, player }) => {
        await openPage(page, settled, name, name === "family" ? `?id=${player.companionId}` : undefined);
    });
}
