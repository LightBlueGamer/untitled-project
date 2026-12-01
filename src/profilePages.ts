import { Router } from "express";
import { join } from "node:path";
import { websiteAssets } from "./websiteAssets.js";

export function profilePages(projectRoot: string, sendPage = websiteAssets(projectRoot).sendPage) {
    const router = Router();
    router.get("/leaderboard.html", (request, response) => {
        response.redirect(301, `/leaderboard${request.url.slice(request.path.length)}`);
    });
    router.get("/leaderboard", async (request, response) => {
        if (request.query.view === "profile" || typeof request.query.id === "string" && request.query.id.length > 0) {
            response.redirect(302, `/profile${request.url.slice(request.path.length)}`);
            return;
        }
        await sendPage(response, join(projectRoot, "public", "leaderboard.html"));
    });
    router.get("/profile.html", (request, response) => {
        response.redirect(301, `/profile${request.url.slice(request.path.length)}`);
    });
    router.get("/profile", async (_request, response) => {
        await sendPage(response, join(projectRoot, "public", "profile.html"));
    });
    return router;
}
