import { afterEach, describe, expect, test, vi } from "vitest";
import express from "express";
import { mkdtemp, mkdir, readFile, rename, rm, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { get } from "node:http";
import { createHash } from "node:crypto";
import { websiteAssets } from "../src/web/websiteAssets.js";

vi.mock("node:fs/promises", async importOriginal => {
    const actual = await importOriginal<typeof import("node:fs/promises")>();
    return { ...actual, readFile: vi.fn(actual.readFile) };
});

afterEach(() => { vi.useRealTimers(); });

describe("website update versions", () => {
    test("only rereads changed files and detects replacements, additions and removals", async () => {
        const root = await mkdtemp(join(tmpdir(), "website-cache-"));
        try {
            await mkdir(join(root, "public"));
            await mkdir(join(root, "private"));
            const script = join(root, "public", "app.js");
            const page = join(root, "private", "admin.html");
            const fixed = new Date("2020-01-01T00:00:00Z");
            await writeFile(script, "old");
            await utimes(script, fixed, fixed);
            await writeFile(page, "admin");
            const site = websiteAssets(root);
            const initial = await site.version();
            vi.useFakeTimers({ toFake: ["Date"] });
            const advance = () => vi.setSystemTime(Date.now() + 5_001);
            vi.mocked(readFile).mockClear();

            advance();
            expect(await site.version()).toBe(initial);
            expect(readFile).not.toHaveBeenCalled();

            await writeFile(script, "new");
            await utimes(script, fixed, fixed);
            advance();
            const [changed, concurrent] = await Promise.all([site.version(), site.version()]);
            expect(concurrent).toBe(changed);
            expect(changed).not.toBe(initial);
            expect(vi.mocked(readFile).mock.calls.map(call => call[0])).toEqual([script]);
            expect(await websiteAssets(root).version()).toBe(changed);

            const replacement = join(root, "public", "replacement.js");
            await writeFile(replacement, "old");
            await utimes(replacement, fixed, fixed);
            await rename(replacement, script);
            advance();
            expect(await site.version()).toBe(initial);
            await writeFile(replacement, "new");
            await utimes(replacement, fixed, fixed);
            await rename(replacement, script);
            advance();
            expect(await site.version()).toBe(changed);

            vi.mocked(readFile).mockClear();
            await utimes(script, new Date("2021-01-01T00:00:00Z"), new Date("2021-01-01T00:00:00Z"));
            advance();
            expect(await site.version()).toBe(changed);
            expect(vi.mocked(readFile).mock.calls.map(call => call[0])).toEqual([script]);

            const added = join(root, "public", "added.txt");
            await writeFile(added, "extra");
            advance();
            expect(await site.version()).not.toBe(changed);
            await unlink(added);
            advance();
            expect(await site.version()).toBe(changed);

            await writeFile(script, "bad");
            vi.mocked(readFile).mockRejectedValueOnce(new Error("read failed"));
            advance();
            await expect(site.version()).rejects.toThrow("read failed");
            expect(await site.version()).not.toBe(changed);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    async function withSite(run: (site: ReturnType<typeof websiteAssets>, root: string, base: string) => Promise<void>) {
        const root = await mkdtemp(join(tmpdir(), "website-updates-"));
        try {
            await mkdir(join(root, "public", "scripts"), { recursive: true });
            await mkdir(join(root, "public", "styles"));
            await mkdir(join(root, "private"));
            await writeFile(join(root, "public", "index.html"),
                '<html><head><link rel="stylesheet" href="/styles/main.css?v=old"></head><body><script src="/scripts/app.js"></script></body></html>');
            await writeFile(join(root, "public", "other.html"), '<html><head></head><body><script src="/scripts/other.js"></script></body></html>');
            await writeFile(join(root, "private", "admin.html"), "<html><head></head><body>Admin</body></html>");
            await writeFile(join(root, "public", "styles", "main.css"), "style");
            for (const name of ["app", "other", "site-update", "error-report"]) {
                await writeFile(join(root, "public", "scripts", `${name}.js`), name);
            }
            const site = websiteAssets(root);
            const app = express();
            app.get("/", async (_request, response) => { await site.sendPage(response, join(root, "public", "index.html")); });
            app.use(site.cacheHeaders);
            app.use(express.static(join(root, "public")));
            const server = app.listen(0);
            try {
                await new Promise<void>(resolve => server.once("listening", resolve));
                const address = server.address();
                if (!address || typeof address === "string") throw new Error("Missing test address");
                await run(site, root, `http://127.0.0.1:${address.port}`);
            } finally {
                await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
            }
        } finally { await rm(root, { recursive: true, force: true }); }
    }
    const digest = (contents: string) => createHash("sha256").update(contents).digest("hex");
    const expireVersion = () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.now() + 5_001);
    };

    test("gives each script and stylesheet its own version", async () => {
        await withSite(async (site, root, base) => {
            const response = await fetch(`${base}/`);
            expect(response.headers.get("cache-control")).toBe("no-store");
            const html = await response.text();
            expect(html).toContain(`data-website-version="${await site.version("public/index.html")}" data-website-page="public/index.html"`);
            expect(html).toContain(`href="/styles/main.css?v=${digest("style")}"`);
            expect(html).toContain(`src="/scripts/app.js?v=${digest("app")}"`);
            expect(html).toContain(`src="/scripts/site-update.js?v=${digest("site-update")}"`);
            expect(html).toContain(`<head><script src="/scripts/error-report.js?v=${digest("error-report")}"></script>`);

            await writeFile(join(root, "public", "scripts", "app.js"), "new");
            expireVersion();
            const updated = await (await fetch(`${base}/`)).text();
            expect(updated).toContain(`/scripts/app.js?v=${digest("new")}`);
            expect(updated).toContain(`/styles/main.css?v=${digest("style")}`);
        });
    });

    test("only caches a file for good under the version of its current contents", async () => {
        await withSite(async (_site, root, base) => {
            const script = join(root, "public", "scripts", "app.js");
            const url = `${base}/scripts/app.js`;
            const versioned = await fetch(`${url}?v=${digest("app")}`);
            expect(versioned.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
            expect(await versioned.text()).toBe("app");
            expect((await fetch(`${url}?v=${digest("other")}`)).headers.get("cache-control")).toBe("no-cache");
            const unversioned = await fetch(url);
            expect(unversioned.headers.get("cache-control")).toBe("no-cache");
            const etag = unversioned.headers.get("etag");
            expect(etag).toBeTruthy();
            const conditionalStatus = await new Promise<number | undefined>((resolve, reject) => {
                get(url, { headers: { "If-None-Match": etag! } }, result => {
                    result.resume();
                    result.on("end", () => resolve(result.statusCode));
                }).on("error", reject);
            });
            expect(conditionalStatus).toBe(304);

            await writeFile(`${script}.new`, "new");
            await rename(`${script}.new`, script);
            const justChanged = await fetch(`${url}?v=${digest("app")}`);
            expect(justChanged.headers.get("cache-control")).toBe("no-cache");
            expect(await justChanged.text()).toBe("new");
            expireVersion();
            expect((await fetch(`${url}?v=${digest("app")}`)).headers.get("cache-control")).toBe("no-cache");
            expect((await fetch(`${url}?v=${digest("new")}`)).headers.get("cache-control")).toContain("immutable");
        });
    });

    test("changes a page's version only when that page or its files change", async () => {
        await withSite(async (site, root) => {
            const pages = ["public/index.html", "public/other.html", "private/admin.html"];
            const versions = () => Promise.all(pages.map(page => site.version(page)));
            const changedBy = async (path: string, contents: string) => {
                const before = await versions();
                const total = await site.version();
                await writeFile(join(root, path), contents);
                expireVersion();
                const after = await versions();
                expect(await site.version()).not.toBe(total);
                return pages.filter((_page, index) => before[index] !== after[index]);
            };
            expect(await changedBy("public/scripts/app.js", "new")).toEqual(["public/index.html"]);
            expect(await changedBy("public/styles/main.css", "new")).toEqual(["public/index.html"]);
            expect(await changedBy("private/admin.html", "<html><head></head><body>Other</body></html>")).toEqual(["private/admin.html"]);
            expect(await changedBy("public/scripts/unused.js", "new")).toEqual([]);
            expect(await changedBy("public/scripts/site-update.js", "new")).toEqual(pages);
            expect(await site.version("public/missing.html")).toBe(await site.version());
            expect(await site.version("../outside.html")).toBe(await site.version());
        });
    });
});

describe("open website tabs", () => {
    test("skips checks while hidden and checks immediately when visible again", async () => {
        const original = "a".repeat(64);
        let version = original;
        let interval: () => Promise<void> = async () => { throw new Error("Update polling was not initialized"); };
        const listeners: Record<string, (event: { persisted?: boolean }) => void> = {};
        const reload = vi.fn();
        const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ version }) }));
        const document = {
            currentScript: { dataset: { websiteVersion: original } }, visibilityState: "hidden",
            addEventListener: (name: string, handler: (event: { persisted?: boolean }) => void) => { listeners[name] = handler; },
        };
        const context = createContext({
            document, fetch, console,
            window: {
                location: { reload }, setInterval: (handler: () => Promise<void>) => { interval = handler; },
                addEventListener: (name: string, handler: (event: { persisted?: boolean }) => void) => { listeners[name] = handler; },
            },
        });
        runInContext(await readFile("public/scripts/site-update.js", "utf8"), context);
        for (let i = 0; i < 4; i++) await interval();
        listeners.pageshow({ persisted: true });
        expect(fetch).not.toHaveBeenCalled();

        document.visibilityState = "visible";
        listeners.visibilitychange({});
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
        await new Promise(resolve => setTimeout(resolve, 0));
        await interval();
        expect(fetch).toHaveBeenCalledTimes(2);

        document.visibilityState = "hidden";
        version = "b".repeat(64);
        await interval();
        listeners.pageshow({ persisted: true });
        expect(fetch).toHaveBeenCalledTimes(2);
        document.visibilityState = "visible";
        listeners.visibilitychange({});
        await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
        expect(fetch).toHaveBeenCalledTimes(3);
        await interval();
        expect(fetch).toHaveBeenCalledTimes(3);
    });

    test("reloads when the version changes, and retries after a failed check", async () => {
        const original = "a".repeat(64);
        let version = original;
        let fail = false;
        let interval: () => Promise<void> = async () => { throw new Error("Update polling was not initialized"); };
        const listeners: Record<string, (event: { persisted?: boolean }) => void> = {};
        const reload = vi.fn();
        const fetch = vi.fn(async () => {
            if (fail) throw new Error("Offline");
            return { ok: true, json: async () => ({ version }) };
        });
        const consoleError = vi.fn();
        const context = createContext({
            document: {
                currentScript: { dataset: { websiteVersion: original } }, visibilityState: "visible",
                addEventListener: (name: string, handler: (event: { persisted?: boolean }) => void) => { listeners[name] = handler; },
            },
            window: {
                location: { reload }, setInterval: (handler: () => Promise<void>, delay: number) => {
                    expect(delay).toBe(15_000); interval = handler;
                },
                addEventListener: (name: string, handler: (event: { persisted?: boolean }) => void) => { listeners[name] = handler; },
            },
            fetch, console: { error: consoleError },
        });
        runInContext(await readFile("public/scripts/site-update.js", "utf8"), context);
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(reload).not.toHaveBeenCalled();
        fail = true;
        await interval();
        await vi.waitFor(() => expect(consoleError).toHaveBeenCalled());
        expect(reload).not.toHaveBeenCalled();
        fail = false;
        version = "b".repeat(64);
        listeners.visibilitychange({});
        await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
        await interval();
        listeners.pageshow({ persisted: true });
        expect(reload).toHaveBeenCalledTimes(1);
    });

    test("asks about its own page and waits until a game has been over for a full check", async () => {
        let playing = true;
        let interval: () => Promise<void> = async () => { throw new Error("Update polling was not initialized"); };
        const reload = vi.fn();
        const fetch = vi.fn(async (_url: string) => ({ ok: true, json: async () => ({ version: "b".repeat(64) }) }));
        const context = createContext({
            document: {
                currentScript: { dataset: { websiteVersion: "a".repeat(64), websitePage: "public/casino.html" } },
                visibilityState: "visible", addEventListener: vi.fn(),
            },
            window: {
                siteReloadGuards: [() => false, () => playing],
                location: { reload }, setInterval: (handler: () => Promise<void>) => { interval = handler; },
                addEventListener: vi.fn(),
            },
            fetch, console,
        });
        runInContext(await readFile("public/scripts/site-update.js", "utf8"), context);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(fetch.mock.calls[0][0]).toBe("/api/site-version?page=public%2Fcasino.html");
        await interval();
        expect(reload).not.toHaveBeenCalled();
        playing = false;
        await interval();
        expect(reload).not.toHaveBeenCalled();
        playing = true;
        await interval();
        playing = false;
        await interval();
        expect(reload).not.toHaveBeenCalled();
        await interval();
        expect(reload).toHaveBeenCalledOnce();
    });
});
