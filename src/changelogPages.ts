import { Router } from "express";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import MarkdownIt from "markdown-it";
import { websiteAssets } from "./websiteAssets.js";

export function changelogPages(projectRoot: string, sendPage = websiteAssets(projectRoot).sendPage) {
    const router = Router();
    const markdown = new MarkdownIt({ html: false });
    markdown.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
        const token = tokens[index];
        const href = token.attrGet("href");
        if (href === "README.md" || href === "./README.md") {
            token.attrSet("href", "/wiki");
        }
        return renderer.renderToken(tokens, index, options);
    };

    router.get("/changelog.html", (request, response) => {
        response.redirect(301, `/changelog${request.url.slice(request.path.length)}`);
    });
    router.get("/changelog", async (_request, response) => {
        await sendPage(response, join(projectRoot, "public", "changelog.html"));
    });
    router.get("/api/changelog", async (_request, response) => {
        const source = await readFile(join(projectRoot, "CHANGELOG.md"), "utf8");
        const tokens = markdown.parse(source, {});
        if (tokens[0]?.type === "heading_open" && tokens[0].tag === "h1") {
            tokens.splice(0, 3);
        }
        response.setHeader("Cache-Control", "no-store");
        response.json({ html: markdown.renderer.render(tokens, markdown.options, {}) });
    });
    return router;
}
