import { randomUUID } from "node:crypto";
import { raw, Router, type RequestHandler, type Response } from "express";
import Player from "../classes/Player.js";
import { profileImage } from "../bot/ledgerImages.js";
import { profileCardCompanions } from "../bot/profileCard.js";
import { getPool } from "../core/database.js";
import { getApprovedProfileArt, normalizeProfileArt, profileArtMaxBytes, profileArtModerators } from "../game/players/profileCardArt.js";
import { getProfileBadges } from "../game/players/profileBadges.js";
import { loadSession } from "../web/auth.js";

const router = Router();
const imageBody = raw({ type: ["image/png", "image/jpeg", "image/webp", "application/octet-stream"], limit: profileArtMaxBytes });

const authenticated: RequestHandler = async (request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    try {
        const user = await loadSession(request.headers.cookie);
        if (!user) {
            response.status(401).json({ error: "Login required." });
            return;
        }
        response.locals.userId = user.id;
        response.locals.moderator = profileArtModerators().includes(user.id);
        if (!["GET", "HEAD"].includes(request.method) && request.get("X-Requested-With") !== "XMLHttpRequest") {
            response.status(400).json({ error: "Invalid request." });
            return;
        }
        next();
    } catch (error) {
        next(error);
    }
};

const moderator: RequestHandler = (_request, response, next) => {
    if (!response.locals.moderator) {
        response.status(403).json({ error: "Moderator access required." });
        return;
    }
    next();
};

router.use(authenticated);

router.get("/me", async (_request, response) => {
    try {
        const result = await getPool().query<{ status: string; approved: boolean }>(
            "SELECT status, approved_image IS NOT NULL AS approved FROM profile_card_art WHERE user_id = $1", [response.locals.userId],
        );
        response.json({
            status: result.rows[0]?.status ?? "none",
            approved: result.rows[0]?.approved ?? false,
            moderator: response.locals.moderator,
            uploadsAvailable: profileArtModerators().length > 0,
        });
    } catch (error) {
        console.error("Could not load profile card art:", error);
        response.status(500).json({ error: "Could not load profile card art." });
    }
});

router.get("/me/image", async (request, response) => {
    if (request.query.kind !== "pending" && request.query.kind !== "approved") {
        response.status(400).json({ error: "Invalid image selection." });
        return;
    }
    try {
        const result = await getPool().query<{ image: Buffer | null }>(
            request.query.kind === "pending"
                ? "SELECT pending_image AS image FROM profile_card_art WHERE user_id = $1"
                : "SELECT approved_image AS image FROM profile_card_art WHERE user_id = $1",
            [response.locals.userId],
        );
        if (!result.rows[0]?.image) {
            response.status(404).end();
            return;
        }
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.type("png").send(result.rows[0].image);
    } catch (error) {
        console.error("Could not load your profile card art:", error);
        response.status(500).json({ error: "Could not load your artwork." });
    }
});

async function sendCardPreview(userId: string, artwork: Buffer | null, response: Response): Promise<void> {
    const player = await Player.findById(userId);
    if (!player) {
        response.status(404).json({ error: "Player not found. Participate in Discord first." });
        return;
    }
    const [companions, badges] = await Promise.all([profileCardCompanions(player), getProfileBadges(userId)]);
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.type("gif").send(profileImage(player, companions, artwork, badges));
}

router.get("/me/card", async (request, response) => {
    if (request.query.kind !== "pending" && request.query.kind !== "active") {
        response.status(400).json({ error: "Invalid preview selection." });
        return;
    }
    try {
        let artwork: Buffer | null;
        if (request.query.kind === "pending") {
            const result = await getPool().query<{ pending_image: Buffer | null }>(
                "SELECT pending_image FROM profile_card_art WHERE user_id = $1", [response.locals.userId],
            );
            artwork = result.rows[0]?.pending_image ?? null;
            if (!artwork) {
                response.status(404).json({ error: "No pending artwork." });
                return;
            }
        } else {
            artwork = await getApprovedProfileArt(response.locals.userId);
        }
        await sendCardPreview(response.locals.userId, artwork, response);
    } catch (error) {
        console.error("Could not render profile card preview:", error);
        response.status(500).json({ error: "Could not render profile card preview." });
    }
});

const decodeImage: RequestHandler = (request, response, next) => {
    if (!Buffer.isBuffer(request.body)) {
        response.status(400).json({ error: "Choose a PNG, JPEG, or WebP image." });
        return;
    }
    try {
        response.locals.profileArt = normalizeProfileArt(request.body);
        next();
    } catch (error) {
        response.status(400).json({ error: error instanceof Error ? error.message : "Invalid image." });
    }
};

router.post("/me/card", imageBody, decodeImage, async (_request, response) => {
    try {
        await sendCardPreview(response.locals.userId, response.locals.profileArt, response);
    } catch (error) {
        console.error("Could not render profile card preview:", error);
        response.status(500).json({ error: "Could not render profile card preview." });
    }
});

const requireModeration: RequestHandler = (_request, response, next) => {
    if (!profileArtModerators().length) {
        response.status(503).json({ error: "Profile art moderation is not configured." });
        return;
    }
    next();
};

router.put("/me", requireModeration, imageBody, decodeImage, async (_request, response) => {
    try {
        await getPool().query(
            `INSERT INTO profile_card_art (user_id, pending_image, pending_id, submitted_at, status)
             VALUES ($1, $2, $3, now(), 'pending')
             ON CONFLICT (user_id) DO UPDATE SET pending_image = EXCLUDED.pending_image,
             pending_id = EXCLUDED.pending_id, submitted_at = EXCLUDED.submitted_at, status = 'pending'`,
            [response.locals.userId, response.locals.profileArt, randomUUID()],
        );
        response.json({ status: "pending" });
    } catch (error) {
        console.error("Could not submit profile card art:", error);
        response.status(500).json({ error: "Could not submit profile card art." });
    }
});

router.delete("/me", async (_request, response) => {
    try {
        await getPool().query("DELETE FROM profile_card_art WHERE user_id = $1", [response.locals.userId]);
        response.json({ status: "none" });
    } catch (error) {
        console.error("Could not remove profile card art:", error);
        response.status(500).json({ error: "Could not remove profile card art." });
    }
});

router.get("/review", moderator, async (_request, response) => {
    try {
        const result = await getPool().query(
            "SELECT user_id, pending_id, submitted_at FROM profile_card_art WHERE pending_id IS NOT NULL ORDER BY submitted_at, user_id LIMIT 50",
        );
        response.json({ submissions: result.rows });
    } catch (error) {
        console.error("Could not load profile art review queue:", error);
        response.status(500).json({ error: "Could not load review queue." });
    }
});

router.get("/review/:id/image", moderator, async (request, response) => {
    if (typeof request.params.id !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(request.params.id)) {
        response.status(404).end();
        return;
    }
    try {
        const result = await getPool().query<{ pending_image: Buffer }>(
            "SELECT pending_image FROM profile_card_art WHERE pending_id = $1", [request.params.id],
        );
        if (!result.rows[0]) {
            response.status(404).end();
            return;
        }
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.type("png").send(result.rows[0].pending_image);
    } catch (error) {
        console.error("Could not load profile art for review:", error);
        response.status(500).json({ error: "Could not load image." });
    }
});

router.post("/review/:id/:decision", moderator, async (request, response) => {
    const { id, decision } = request.params;
    if (typeof id !== "string" || typeof decision !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ||
        !["approve", "reject"].includes(decision)) {
        response.status(400).json({ error: "Invalid review decision." });
        return;
    }
    try {
        const result = await getPool().query(
            decision === "approve"
                ? `UPDATE profile_card_art SET approved_image = pending_image,
                   pending_image = NULL, pending_id = NULL, status = 'approved' WHERE pending_id = $1`
                : `UPDATE profile_card_art SET pending_image = NULL, pending_id = NULL,
                   status = 'rejected' WHERE pending_id = $1`,
            [id],
        );
        if (!result.rowCount) {
            response.status(409).json({ error: "This submission is no longer pending." });
            return;
        }
        response.json({ status: decision === "approve" ? "approved" : "rejected" });
    } catch (error) {
        console.error("Could not review profile card art:", error);
        response.status(500).json({ error: "Could not save review decision." });
    }
});

router.delete("/review/approved/:userId", moderator, async (request, response) => {
    if (typeof request.params.userId !== "string" || !/^\d{1,20}$/.test(request.params.userId)) {
        response.status(400).json({ error: "Enter a Discord user ID." });
        return;
    }
    try {
        const result = await getPool().query(
            `UPDATE profile_card_art SET approved_image = NULL,
             status = CASE WHEN pending_id IS NULL THEN 'none' ELSE status END
             WHERE user_id = $1 AND approved_image IS NOT NULL`,
            [request.params.userId],
        );
        if (!result.rowCount) {
            response.status(404).json({ error: "No approved image for that user." });
            return;
        }
        response.json({ status: "removed" });
    } catch (error) {
        console.error("Could not revoke profile card art:", error);
        response.status(500).json({ error: "Could not revoke approved art." });
    }
});

export default router;
