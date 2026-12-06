import { json, Router, type Request, type Response, type NextFunction } from "express";
import { loadSession } from "../../web/auth.js";
import { BattleError, type BattleAction } from "../../game/companions/companionBattle.js";
import { BattleRequestError, getBattle, startBattle, updateBattle } from "../../game/companions/companionBattleStorage.js";

const router = Router();

router.use(async (request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    const user = await loadSession(request.headers.cookie);
    if (!user) {
        response.status(401).json({ error: "Login required." });
        return;
    }
    if (request.method !== "GET" && (!request.is("application/json") || request.get("X-Requested-With") !== "XMLHttpRequest")) {
        response.status(400).json({ error: "Invalid request." });
        return;
    }
    response.locals.userId = user.id;
    next();
}, json({ limit: "4kb" }));

router.get("/", async (_request, response) => {
    response.json({ match: await getBattle(response.locals.userId) });
});

router.post("/start", async (_request, response) => {
    response.json({ match: await startBattle(response.locals.userId) });
});

router.post("/:id/action", async (request, response) => {
    const { move, slot, revision }: Record<string, unknown> = request.body ?? {};
    if (!Number.isSafeInteger(revision) || typeof revision !== "number" || revision < 0) {
        response.status(400).json({ error: "Invalid battle revision." });
        return;
    }
    let action: BattleAction | "forfeit";
    if (move === "attack" || move === "special" || move === "defend" || move === "rest") action = { move };
    else if (move === "switch" && typeof slot === "number" && Number.isInteger(slot)) action = { move, slot };
    else if (move === "forfeit") action = "forfeit";
    else {
        response.status(400).json({ error: "Choose a valid battle action." });
        return;
    }
    response.json({ match: await updateBattle(response.locals.userId, String(request.params.id), revision, action) });
});

router.use((error: unknown, _request: Request, response: Response, next: NextFunction) => {
    if (error instanceof BattleRequestError || error instanceof BattleError) {
        response.status(error instanceof BattleRequestError ? error.status : 400).json({ error: error.message });
        return;
    }
    next(error);
});

export default router;
