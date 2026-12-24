import { Router } from "express";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { companions } from "../../resources/companions.js";
import { companionImage, companionImageUrl, companionThumbnailUrl } from "../../resources/companionImages.js";
import { getDiscordProfile } from "../../web/discordProfile.js";
import { anonymousNames } from "../../web/anonymousPlayers.js";

const router = Router();
const badgeDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "../../../src/resources/badges/web");
const badge = (name: string) => readFileSync(resolve(badgeDirectory, `${name}.webp`));
const badges = new Map([
    ["artist-badge", badge("Artist_Badge")],
    ["developer-badge", badge("Developer_Badge")],
    ...["first", "second", "third"].flatMap((place, index): [string, Buffer][] => [
        [`money-rank-${index + 1}-badge`, badge(`${place}_money`)],
        [`xp-rank-${index + 1}-badge`, badge(`${place}_xp`)],
    ]),
]);

for (const [path, image] of badges) {
    router.get(`/${path}`, (_request, response) => {
        response.setHeader("Cache-Control", "public, max-age=86400");
        response.type("webp").send(image);
    });
}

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
        const hidden = await anonymousNames(roles.map(({ id }) => id).filter(Boolean));
        const people = await Promise.all(roles.map(async ({ role, id }) => ({
            role,
            configured: Boolean(id),
            profile: hidden.has(id) ? { username: null, displayName: hidden.get(id), avatarUrl: null }
                : id ? await getDiscordProfile(id) : null,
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
