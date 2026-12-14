import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import express from "express";
import { expect, test, vi } from "vitest";
import { changelogPages } from "../src/web/changelogPages.js";

async function withChangelog(root: string, run: (url: string) => Promise<void>) {
    const app = express();
    app.use(changelogPages(root));
    const server = app.listen(0, "127.0.0.1");
    try {
        await new Promise<void>(resolve => server.once("listening", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing test address");
        await run(`http://127.0.0.1:${address.port}`);
    } finally {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
}

test("serves the public changelog page and full official release notes", async () => {
    await withChangelog(process.cwd(), async url => {
        const page = await fetch(`${url}/changelog`);
        expect(page.status).toBe(200);
        const html = await page.text();
        expect(html).toContain("<h1>Changelog</h1>");
        expect(html).toMatch(/src="\/scripts\/changelog\.js\?v=[a-f0-9]{64}"/);
        expect(html).toContain("data-website-version=");
        const response = await fetch(`${url}/api/changelog`);
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        const content = (await response.json()).html;
        expect(content).toContain("<h2>[1.0.0] - 2026-12-02</h2>");
        expect(content).toContain("<strong>First official release.</strong>");
        expect(content).toContain("<code>/rob</code>");
        expect(content).toContain("<h3>Documentation</h3>");
        expect(content).toContain('href="/wiki"');
        expect(content).not.toContain("<h1>");
        const redirect = await fetch(`${url}/changelog.html?release=1.0.0`, { redirect: "manual" });
        expect(redirect.status).toBe(301);
        expect(redirect.headers.get("location")).toBe("/changelog?release=1.0.0");
    });
});

test("reads new releases without copying content and escapes embedded HTML and unsafe links", async () => {
    const root = await mkdtemp(join(tmpdir(), "changelog-page-"));
    try {
        const path = join(root, "CHANGELOG.md");
        const initial = "# Changelog\n\n## [1.0.0] - 2026-12-02\n\n- Original release.\n";
        await writeFile(path, initial);
        await withChangelog(root, async url => {
            expect((await (await fetch(`${url}/api/changelog`)).json()).html).toContain("Original release.");
            await writeFile(path, initial.replace("## [1.0.0]", [
                "## [1.1.0] - 2026-12-03",
                "",
                "- A **new** feature.",
                "",
                '<script>alert("unsafe")</script>',
                "",
                "[Unsafe](javascript:alert(1))",
                "",
                "## [1.0.0]",
            ].join("\n")));
            const { html } = await (await fetch(`${url}/api/changelog`)).json();
            expect(html.indexOf("[1.1.0]")).toBeLessThan(html.indexOf("[1.0.0]"));
            expect(html).toContain("<strong>new</strong>");
            expect(html).toContain("Original release.");
            expect(html).toContain("&lt;script&gt;");
            expect(html).not.toContain("<script>");
            expect(html).not.toContain('href="javascript:');
        });
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test.each(["success", "http-error", "network-error", "empty"] as const)(
    "loads release notes with explicit failure feedback: %s", async outcome => {
        const content = { innerHTML: "", classList: { remove: vi.fn() }, setAttribute: vi.fn() };
        const status = { textContent: "Loading release notes..." };
        const fetch = vi.fn(async () => {
            if (outcome === "network-error") throw new Error("Offline");
            return {
                ok: outcome !== "http-error", status: 500,
                json: async () => ({ html: outcome === "empty" ? "" : "<h2>Release</h2>" }),
            };
        });
        const error = vi.fn();
        const context = createContext({
            document: { querySelector: (selector: string) => selector === "#changelogContent" ? content : status },
            fetch, console: { error },
        });
        runInContext(await readFile("public/scripts/changelog.js", "utf8"), context);
        await vi.waitFor(() => expect(content.setAttribute).toHaveBeenCalledWith("aria-busy", "false"));
        expect(fetch).toHaveBeenCalledWith("/api/changelog", { cache: "no-store" });
        if (outcome === "success") {
            expect(content.innerHTML).toBe("<h2>Release</h2>");
            expect(content.classList.remove).toHaveBeenCalledWith("hidden");
            expect(status.textContent).toBe("");
            expect(error).not.toHaveBeenCalled();
        } else {
            expect(status.textContent).toContain("Could not load release notes.");
            expect(content.classList.remove).not.toHaveBeenCalled();
            expect(error).toHaveBeenCalled();
        }
    },
);
