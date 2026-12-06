import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import type { Response } from "express";

export function websiteAssets(projectRoot: string) {
    let cached: { version: string; checkedAt: number } | undefined;
    let checking: Promise<string> | undefined;

    async function calculateVersion(): Promise<string> {
        const hash = createHash("sha256");
        async function addDirectory(directory: string): Promise<void> {
            const entries = await readdir(directory, { withFileTypes: true });
            entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
            for (const entry of entries) {
                const path = join(directory, entry.name);
                if (entry.isDirectory()) await addDirectory(path);
                else if (entry.isFile()) {
                    const contents = await readFile(path);
                    hash.update(relative(projectRoot, path).replaceAll("\\", "/"));
                    hash.update("\0");
                    hash.update(String(contents.length));
                    hash.update("\0");
                    hash.update(contents);
                }
            }
        }
        await addDirectory(join(projectRoot, "public"));
        await addDirectory(join(projectRoot, "private"));
        return hash.digest("hex");
    }

    async function version(): Promise<string> {
        if (cached && Date.now() - cached.checkedAt < 5_000) return cached.version;
        if (!checking) {
            checking = calculateVersion().then(value => {
                cached = { version: value, checkedAt: Date.now() };
                return value;
            }).finally(() => { checking = undefined; });
        }
        return checking;
    }

    async function sendPage(response: Response, path: string): Promise<void> {
        const currentVersion = await version();
        const html = await readFile(path, "utf8");
        if (!html.includes("</head>")) throw new Error(`Website page has no closing head tag: ${path}`);
        const script = `<script defer src="/scripts/site-update.js" data-website-version="${currentVersion}"></script>`;
        response.setHeader("Cache-Control", "no-store");
        response.type("html").send(html.replace("</head>", `${script}</head>`));
    }

    return { version, sendPage };
}
