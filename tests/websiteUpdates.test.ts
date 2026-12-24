import { afterEach, describe, expect, test, vi } from "vitest";
import express from "express";
import { mkdtemp, mkdir, readFile, rename, rm, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { get } from "node:http";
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

    test("tracks website content changes and embeds the page version", async () => {
        const root = await mkdtemp(join(tmpdir(), "website-updates-"));
        try {
            await mkdir(join(root, "public", "scripts"), { recursive: true });
            await mkdir(join(root, "private"));
            const page = join(root, "public", "index.html");
            const script = join(root, "public", "scripts", "app.js");
            await writeFile(page, '<html><head><link rel="stylesheet" href="/styles/main.css?v=old"></head><body><script src="/scripts/app.js"></script></body></html>');
            await writeFile(script, "old");
            await writeFile(join(root, "private", "admin.html"), "<html><head></head><body>Admin</body></html>");
            const site = websiteAssets(root);
            const initial = await site.version();
            expect(await site.version()).toBe(initial);
            const app = express();
            app.get("/", async (_request, response) => { await site.sendPage(response, page); });
            app.use(site.cacheHeaders);
            app.use(express.static(join(root, "public")));
            const server = app.listen(0);
            try {
                await new Promise<void>(resolve => server.once("listening", resolve));
                const address = server.address();
                if (!address || typeof address === "string") throw new Error("Missing test address");
                const response = await fetch(`http://127.0.0.1:${address.port}/`);
                expect(response.headers.get("cache-control")).toBe("no-store");
                const html = await response.text();
                expect(html).toContain(`data-website-version="${initial}"`);
                expect(html).toContain(`/styles/main.css?v=${initial}`);
                expect(html).toContain(`/scripts/app.js?v=${initial}`);
                expect(html).toContain(`/scripts/site-update.js?v=${initial}`);
                expect(html).toContain(`<head><script src="/scripts/error-report.js?v=${initial}"></script>`);
                expect(await (await fetch(`http://127.0.0.1:${address.port}/scripts/app.js`)).text()).toBe("old");
                const versioned = await fetch(`http://127.0.0.1:${address.port}/scripts/app.js?v=${initial}`);
                expect(versioned.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
                expect(await versioned.text()).toBe("old");
                const unversioned = await fetch(`http://127.0.0.1:${address.port}/scripts/app.js`);
                expect(unversioned.headers.get("cache-control")).toBe("no-cache");
                const etag = unversioned.headers.get("etag");
                expect(etag).toBeTruthy();
                const conditionalStatus = await new Promise<number | undefined>((resolve, reject) => {
                    get(`http://127.0.0.1:${address.port}/scripts/app.js`, {
                        headers: { "If-None-Match": etag! },
                    }, result => { result.resume(); result.on("end", () => resolve(result.statusCode)); }).on("error", reject);
                });
                expect(conditionalStatus).toBe(304);
                await writeFile(`${script}.new`, "new");
                await rename(`${script}.new`, script);
                expect(await (await fetch(`http://127.0.0.1:${address.port}/scripts/app.js`)).text()).toBe("new");
                vi.useFakeTimers({ toFake: ["Date"] });
                vi.setSystemTime(Date.now() + 5_001);
                const stale = await fetch(`http://127.0.0.1:${address.port}/scripts/app.js?v=${initial}`);
                expect(stale.headers.get("cache-control")).toBe("no-cache");
                expect(await stale.text()).toBe("new");
            } finally {
                await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
            }
            vi.setSystemTime(Date.now() + 5_001);
            const updated = await site.version();
            expect(updated).not.toBe(initial);
            expect(await websiteAssets(root).version()).toBe(updated);
            await writeFile(join(root, "private", "admin.html"), "<html><head></head><body>Other</body></html>");
            vi.setSystemTime(Date.now() + 5_001);
            expect(await site.version()).not.toBe(updated);
        } finally { await rm(root, { recursive: true, force: true }); }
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
});
