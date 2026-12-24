import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import { join, relative } from "node:path";
import type { RequestHandler, Response } from "express";

export function websiteAssets(projectRoot: string) {
    let cached: { version: string; checkedAt: number } | undefined;
    let checking: Promise<string> | undefined;
    let files = new Map<string, { stamp: string; size: bigint; digest: string }>();

    function fileStamp(info: BigIntStats): string {
        return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
    }

    async function calculateVersion(): Promise<string> {
        const hash = createHash("sha256");
        const nextFiles = new Map<string, { stamp: string; size: bigint; digest: string }>();
        async function addDirectory(directory: string): Promise<void> {
            const entries = await readdir(directory, { withFileTypes: true });
            entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
            for (const entry of entries) {
                const path = join(directory, entry.name);
                if (entry.isDirectory()) await addDirectory(path);
                else if (entry.isFile()) {
                    const info = await stat(path, { bigint: true });
                    const stamp = fileStamp(info);
                    let file = files.get(path);
                    if (!file || file.stamp !== stamp) {
                        const contents = await readFile(path);
                        if (BigInt(contents.length) !== info.size || fileStamp(await stat(path, { bigint: true })) !== stamp) {
                            throw new Error(`Website file changed while being read: ${path}`);
                        }
                        file = { stamp, size: info.size, digest: createHash("sha256").update(contents).digest("hex") };
                    }
                    nextFiles.set(path, file);
                    hash.update(relative(projectRoot, path).replaceAll("\\", "/"));
                    hash.update("\0");
                    hash.update(String(file.size));
                    hash.update("\0");
                    hash.update(file.digest);
                }
            }
        }
        await addDirectory(join(projectRoot, "public"));
        await addDirectory(join(projectRoot, "private"));
        const result = hash.digest("hex");
        files = nextFiles;
        return result;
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
        if (!html.includes("<head>")) throw new Error(`Website page has no opening head tag: ${path}`);
        if (!html.includes("</head>")) throw new Error(`Website page has no closing head tag: ${path}`);
        const script = `<script defer src="/scripts/site-update.js?v=${currentVersion}" data-website-version="${currentVersion}"></script>`;
        const errorReporter = `<script src="/scripts/error-report.js?v=${currentVersion}"></script>`;
        const versionedHtml = html.replace(
            /(<(?:script|link)\b[^>]*?\b(?:src|href)=["'])(\/(?:scripts|styles)\/[^"'?#]+)(?:\?[^"'#]*)?(["'])/gi,
            `$1$2?v=${currentVersion}$3`,
        );
        response.setHeader("Cache-Control", "no-store");
        response.type("html").send(versionedHtml
            .replace("<head>", `<head>${errorReporter}`)
            .replace("</head>", `${script}</head>`));
    }

    const cacheHeaders: RequestHandler = async (request, response, next) => {
        if ((request.path.startsWith("/scripts/") || request.path.startsWith("/styles/"))
            && typeof request.query.v === "string" && request.query.v === await version()) {
            response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        } else {
            response.setHeader("Cache-Control", "no-cache");
        }
        next();
    };

    return { version, sendPage, cacheHeaders };
}
