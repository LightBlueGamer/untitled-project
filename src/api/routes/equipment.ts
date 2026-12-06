import { json, Router } from "express";
import { loadSession } from "../../web/auth.js";
import Player from "../../classes/Player.js";
import { equipCompanion, unequipCompanion } from "../../game/companions/companionStorage.js";
import { equipPlayerTool, getPlayerScavengeState, unequipPlayerTool } from "../../game/items/itemStorage.js";
import { getCompanion } from "../../resources/companions.js";
import { tools } from "../../resources/items.js";

const router = Router();

router.post("/", async (request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    try {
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
    } catch (error) {
        next(error);
    }
}, json({ limit: "4kb" }), async (request, response) => {
    const { kind, action, key, replace, instanceId } = request.body ?? {};
    if ((kind !== "companion" && kind !== "tool") || (action !== "equip" && action !== "unequip") ||
        typeof key !== "string" || (kind === "companion" ? !getCompanion(key) : !Object.hasOwn(tools, key)) ||
        (replace !== undefined && (action !== "equip" || typeof replace !== "string" || !replace || replace.length > 100)) ||
        (instanceId !== undefined && (kind !== "companion" || typeof instanceId !== "string" || !/^[1-9]\d*$/.test(instanceId)))) {
        response.status(400).json({ error: "Invalid equipment request." });
        return;
    }
    try {
        const player = await Player.findById(response.locals.userId);
        if (!player) {
            response.status(404).json({ error: "Player not found." });
            return;
        }
        const result = kind === "companion"
            ? action === "equip"
                ? await equipCompanion(player.id, key, replace, ...(instanceId === undefined ? [] : [instanceId]))
                : await unequipCompanion(player.id, key, ...(instanceId === undefined ? [] : [instanceId]))
            : action === "equip" ? await equipPlayerTool(player.id, key, replace) : await unequipPlayerTool(player.id, key);
        if (result === "full") {
            const current = kind === "companion"
                ? (await Player.findById(player.id))?.equippedCompanions
                : (await getPlayerScavengeState(player.id)).equippedTools;
            if (!current) throw new Error("Player disappeared while loading equipment");
            response.status(409).json({
                status: "full",
                equipped: current.map(old => ({
                    key: old, name: (kind === "companion" ? getCompanion(old)?.name : tools[old]?.name) ?? old,
                })),
            });
            return;
        }
        if (result === "equipped" || result === "unequipped") {
            response.json({ status: result });
            return;
        }
        const messages = {
            unowned: `You do not own that ${kind}.`,
            "already-equipped": `That ${kind} is already equipped.`,
            "not-equipped": `That ${kind} is not equipped.`,
            stale: "Your equipment or slots changed. Check your equipment and try again.",
        };
        response.status(409).json({ status: result, error: messages[result] });
    } catch (error) {
        console.error("Failed to update equipment:", error);
        response.status(500).json({ error: "Could not update equipment. Check your equipment before trying again." });
    }
});

export default router;
