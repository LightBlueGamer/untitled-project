import { afterEach, describe, expect, test, vi } from "vitest";
import express from "express";
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { websiteAssets } from "../src/web/websiteAssets.js";

afterEach(() => { vi.useRealTimers(); });

describe("website update versions", () => {
    test("tracks website content changes and embeds the page version", async () => {
        const root = await mkdtemp(join(tmpdir(), "website-updates-"));
        try {
            await mkdir(join(root, "public", "scripts"), { recursive: true });
            await mkdir(join(root, "private"));
            const page = join(root, "public", "index.html");
            const script = join(root, "public", "scripts", "app.js");
            await writeFile(page, "<html><head></head><body>Home</body></html>");
            await writeFile(script, "old");
            await writeFile(join(root, "private", "admin.html"), "<html><head></head><body>Admin</body></html>");
            const site = websiteAssets(root);
            const initial = await site.version();
            expect(await site.version()).toBe(initial);
            const app = express();
            app.get("/", async (_request, response) => { await site.sendPage(response, page); });
            app.use(express.static(join(root, "public")));
            const server = app.listen(0);
            try {
                await new Promise<void>(resolve => server.once("listening", resolve));
                const address = server.address();
                if (!address || typeof address === "string") throw new Error("Missing test address");
                const response = await fetch(`http://127.0.0.1:${address.port}/`);
                expect(response.headers.get("cache-control")).toBe("no-store");
                expect(await response.text()).toContain(`data-website-version="${initial}"`);
                expect(await (await fetch(`http://127.0.0.1:${address.port}/scripts/app.js`)).text()).toBe("old");
                await writeFile(`${script}.new`, "new");
                await rename(`${script}.new`, script);
                expect(await (await fetch(`http://127.0.0.1:${address.port}/scripts/app.js`)).text()).toBe("new");
            } finally {
                await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
            }
            vi.useFakeTimers({ toFake: ["Date"] });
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
