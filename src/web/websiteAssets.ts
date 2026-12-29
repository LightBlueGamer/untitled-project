import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import { join, relative } from "node:path";
import type { RequestHandler, Response } from "express";

interface WebsiteFile {
    stamp: string;
    size: bigint;
    digest: string;
    assets: string[];
}

interface WebsiteSnapshot {
    version: string;
    files: Map<string, WebsiteFile>;
}

const assetLinks = /(<(?:script|link)\b[^>]*?\b(?:src|href)=["'])(\/(?:scripts|styles)\/[^"'?#]+)(?:\?[^"'#]*)?(["'])/gi;
const errorReportPath = "/scripts/error-report.js";
const siteUpdatePath = "/scripts/site-update.js";

export function websiteAssets(projectRoot: string) {
    let cached: { snapshot: WebsiteSnapshot; checkedAt: number } | undefined;
    let checking: Promise<WebsiteSnapshot> | undefined;
    let files = new Map<string, WebsiteFile>();

    function fileStamp(info: BigIntStats): string {
        return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
    }

    async function calculateSnapshot(): Promise<WebsiteSnapshot> {
        const hash = createHash("sha256");
        const nextFiles = new Map<string, WebsiteFile>();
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
                        file = {
                            stamp, size: info.size, digest: createHash("sha256").update(contents).digest("hex"),
                            assets: entry.name.endsWith(".html")
                                ? Array.from(contents.toString("utf8").matchAll(assetLinks), match => match[2])
                                : [],
                        };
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
        files = nextFiles;
        return { version: hash.digest("hex"), files: nextFiles };
    }

    async function currentSnapshot(): Promise<WebsiteSnapshot> {
        if (cached && Date.now() - cached.checkedAt < 5_000) return cached.snapshot;
        if (!checking) {
            checking = calculateSnapshot().then(snapshot => {
                cached = { snapshot, checkedAt: Date.now() };
                return snapshot;
            }).finally(() => { checking = undefined; });
        }
        return checking;
    }

    function assetFile(snapshot: WebsiteSnapshot, path: string): WebsiteFile | undefined {
        return snapshot.files.get(join(projectRoot, "public", path));
    }

    function assetUrl(snapshot: WebsiteSnapshot, path: string): string {
        const file = assetFile(snapshot, path);
        return file ? `${path}?v=${file.digest}` : path;
    }

    function pageVersion(snapshot: WebsiteSnapshot, page: string): string {
        const file = page.endsWith(".html") ? snapshot.files.get(join(projectRoot, page)) : undefined;
        if (!file) return snapshot.version;
        const hash = createHash("sha256").update(file.digest);
        for (const path of [errorReportPath, siteUpdatePath, ...file.assets]) {
            hash.update(`\0${path}\0${assetFile(snapshot, path)?.digest ?? "missing"}`);
        }
        return hash.digest("hex");
    }

    async function version(page?: string): Promise<string> {
        const snapshot = await currentSnapshot();
        return page === undefined ? snapshot.version : pageVersion(snapshot, page);
    }

    async function sendPage(response: Response, path: string): Promise<void> {
        const snapshot = await currentSnapshot();
        const page = relative(projectRoot, path).replaceAll("\\", "/");
        const html = await readFile(path, "utf8");
        if (!html.includes("<head>")) throw new Error(`Website page has no opening head tag: ${path}`);
        if (!html.includes("</head>")) throw new Error(`Website page has no closing head tag: ${path}`);
        const script = `<script defer src="${assetUrl(snapshot, siteUpdatePath)}" data-website-version="${pageVersion(snapshot, page)}" data-website-page="${page}"></script>`;
        const errorReporter = `<script src="${assetUrl(snapshot, errorReportPath)}"></script>`;
        const versionedHtml = html.replace(assetLinks,
            (_link, before: string, asset: string, after: string) => `${before}${assetUrl(snapshot, asset)}${after}`);
        response.setHeader("Cache-Control", "no-store");
        response.type("html").send(versionedHtml
            .replace("<head>", `<head>${errorReporter}`)
            .replace("</head>", `${script}</head>`));
    }

    async function isCurrentAsset(path: string, digest: string): Promise<boolean> {
        const file = assetFile(await currentSnapshot(), path);
        if (!file || file.digest !== digest) return false;
        const info = await stat(join(projectRoot, "public", path), { bigint: true }).catch(() => undefined);
        return info !== undefined && fileStamp(info) === file.stamp;
    }

    const cacheHeaders: RequestHandler = async (request, response, next) => {
        if ((request.path.startsWith("/scripts/") || request.path.startsWith("/styles/"))
            && typeof request.query.v === "string" && await isCurrentAsset(request.path, request.query.v)) {
            response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        } else {
            response.setHeader("Cache-Control", "no-cache");
        }
        next();
    };

    return { version, sendPage, cacheHeaders };
}
