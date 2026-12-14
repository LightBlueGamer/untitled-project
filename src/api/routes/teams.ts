import { json, Router } from "express";
import { loadSession } from "../../web/auth.js";
import Player from "../../classes/Player.js";
import { changeCompanionTeam, describeCompanionTeam, getIndividualCompanionTeam, teamCapacity } from "../../game/companions/teamStorage.js";
import { companionImageUrl, companionThumbnailUrl } from "../../resources/companionImages.js";

const router = Router();

router.get("/:id", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const player = await Player.findById(request.params.id);
    if (!player) {
        response.status(404).json({ error: "Player not found." });
        return;
    }
    response.json({ members: describeCompanionTeam(await getIndividualCompanionTeam(player.id)).map(member => {
        const imageUrl = companionImageUrl(member.key, member.gender);
        const thumbnailUrl = imageUrl ? companionThumbnailUrl(member.key, member.gender, false, 288) : undefined;
        return { ...member, ...(imageUrl ? { imageUrl } : {}), ...(thumbnailUrl ? { thumbnailUrl } : {}) };
    }), capacity: teamCapacity });
});

router.post("/", async (request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    const user = await loadSession(request.headers.cookie);
    if (!user) {
        response.status(401).json({ error: "Login required." });
        return;
    }
    if (!request.is("application/json") || request.get("X-Requested-With") !== "XMLHttpRequest") {
        response.status(400).json({ error: "Invalid request." });
        return;
    }
    response.locals.userId = user.id;
    next();
}, json({ limit: "4kb" }), async (request, response) => {
    const { action, key, slot, instanceId } = request.body ?? {};
    if (typeof key !== "string" || !key || key.length > 100 ||
        (action !== "add" && action !== "remove") ||
        (instanceId !== undefined && (action !== "add" || typeof instanceId !== "string" || !/^[1-9]\d*$/.test(instanceId))) ||
        (action === "remove" && (!Number.isInteger(slot) || slot < 1 || slot > teamCapacity))) {
        response.status(400).json({ error: "Choose a companion or a valid team slot." });
        return;
    }
    const result = await changeCompanionTeam(response.locals.userId,
        action === "add" ? { action, key, ...(instanceId === undefined ? {} : { instanceId }) } : { action, slot, expectedKey: key });
    if (result === "added" || result === "removed") {
        response.json({ status: result });
        return;
    }
    const errors = {
        full: "Your team already has five companions.",
        unowned: "You do not own another available copy of that companion.",
        stale: "Your team changed. Refresh and try again.",
        missing: "Player not found.",
        invalid: "That companion does not exist.",
    };
    response.status(result === "missing" ? 404 : result === "invalid" ? 400 : 409).json({ status: result, error: errors[result] });
});

export default router;
