import { Router } from "express";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { companions, type CompanionGender } from "../../resources/companions.js";
import { companionImage, companionImageUrl } from "../../resources/companionImages.js";
import { getDiscordProfile } from "../../web/discordProfile.js";

const router = Router();
const artistBadge = resolve(dirname(fileURLToPath(import.meta.url)), "../../../src/resources/badges/Artist_Badge.png");
const developerBadge = resolve(dirname(fileURLToPath(import.meta.url)), "../../../src/resources/badges/Developer_Badge.png");

router.get("/artist-badge", (_request, response) => {
    response.type("png").send(readFileSync(artistBadge));
});

router.get("/developer-badge", (_request, response) => {
    response.type("png").send(readFileSync(developerBadge));
});

function artwork() {
    const seen = new Set<string>();
    const result: { name: string; imageUrl: string; href: string }[] = [];
    for (const [key, companion] of Object.entries(companions)) {
        const appearances: { gender?: CompanionGender; pregnant?: boolean; label: string }[] = [
            { label: `${companion.name} Female` },
            { gender: "M", label: `${companion.name} Male` },
            { gender: "F", pregnant: true, label: `${companion.name} w/ Child` },
        ];
        for (const { gender, pregnant, label } of appearances) {
            const image = companionImage(key, gender, pregnant);
            if (!image || seen.has(image.path)) continue;
            const imageUrl = companionImageUrl(key, gender, pregnant);
            if (!imageUrl) throw new Error(`Missing artwork URL for ${key}`);
            seen.add(image.path);
            result.push({ name: label, imageUrl, href: `/companion?key=${encodeURIComponent(key)}` });
        }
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
