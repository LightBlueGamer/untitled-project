import { Router } from "express";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { companions } from "../../resources/companions.js";
import { companionImage, companionImageUrl, companionThumbnailUrl } from "../../resources/companionImages.js";
import { getDiscordProfile } from "../../web/discordProfile.js";

const router = Router();
const artistBadge = resolve(dirname(fileURLToPath(import.meta.url)), "../../../src/resources/badges/Artist_Badge.png");
const developerBadge = resolve(dirname(fileURLToPath(import.meta.url)), "../../../src/resources/badges/Developer_Badge.png");
const rankBadges = {
    money: ["first_money", "second_money", "third_money"].map(name =>
        resolve(dirname(fileURLToPath(import.meta.url)), `../../../src/resources/badges/${name}.png`)),
    xp: ["first_xp", "second_xp", "third_xp"].map(name =>
        resolve(dirname(fileURLToPath(import.meta.url)), `../../../src/resources/badges/${name}.png`)),
};

router.get("/artist-badge", (_request, response) => {
    response.type("png").send(readFileSync(artistBadge));
});

router.get("/developer-badge", (_request, response) => {
    response.type("png").send(readFileSync(developerBadge));
});

router.get(/^\/(money|xp)-rank-(1|2|3)-badge$/, (request, response) => {
    const category = request.params[0] as keyof typeof rankBadges;
    const rank = Number(request.params[1]) - 1;
    response.type("png").send(readFileSync(rankBadges[category][rank]));
});

function artwork() {
    const seen = new Set<string>();
    const result: { name: string; imageUrl: string; href: string }[] = [];
    for (const [key, companion] of Object.entries(companions)) {
        const image = companionImage(key);
        if (!image || seen.has(image.path)) continue;
        const imageUrl = companionThumbnailUrl(key, undefined, false, 288) ?? companionImageUrl(key);
        if (!imageUrl) throw new Error(`Missing artwork URL for ${key}`);
        seen.add(image.path);
        result.push({ name: companion.name, imageUrl, href: `/companion?key=${encodeURIComponent(key)}` });
    }
    return result;
}

router.get("/", async (_request, response) => {
    try {
        const roles = [
            { role: "Developer", id: (process.env.DEVELOPER_ID ?? "").trim() },
            { role: "Artist", id: (process.env.ARTIST_ID ?? "").trim() },
        ];
        const people = await Promise.all(roles.map(async ({ role, id }) => ({
            role,
            configured: Boolean(id),
            profile: id ? await getDiscordProfile(id) : null,
            profileUrl: /^\d{15,20}$/.test(id) ? `/profile?id=${encodeURIComponent(id)}` : null,
        })));
        response.setHeader("Cache-Control", "no-store");
        response.json({ people, artwork: artwork() });
    } catch (error) {
        console.error("Could not load credits:", error);
        response.status(500).json({ error: "Could not load credits." });
    }
});

export default router;
