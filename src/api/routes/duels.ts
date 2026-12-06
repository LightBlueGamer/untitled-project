import { json, Router, type Request, type Response, type NextFunction } from "express";
import { loadSession } from "../../web/auth.js";
import { BattleError, type BattleAction } from "../../game/companions/companionBattle.js";
import { BattleRequestError } from "../../game/companions/companionBattleStorage.js";
import {
    acceptDuelChallenge, cancelDuelChallenge, createDuelChallenge, getDuel, getDuelStatus,
    joinDuelQueue, leaveDuelQueue, searchDuelPlayers, updateDuel,
} from "../../game/companions/companionDuelStorage.js";

const router = Router();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

router.get("/status", async (_request, response) => {
    response.json(await getDuelStatus(response.locals.userId));
});

router.get("/players", async (request, response) => {
    if (typeof request.query.search !== "string") {
        response.status(400).json({ error: "Enter a player name or ID." });
        return;
    }
    response.json({ players: await searchDuelPlayers(response.locals.userId, request.query.search) });
});

router.post("/challenges", async (request, response) => {
    if (typeof request.body?.opponent !== "string") {
        response.status(400).json({ error: "Choose another player." });
        return;
    }
    response.json(await createDuelChallenge(response.locals.userId, request.body.opponent, request.body.wager));
});

router.post("/challenges/:id/accept", async (request, response) => {
    if (!uuid.test(String(request.params.id))) {
        response.status(400).json({ error: "Invalid challenge ID." });
        return;
    }
    response.json({ match: await acceptDuelChallenge(response.locals.userId, String(request.params.id)) });
});

router.post("/challenges/:id/cancel", async (request, response) => {
    if (!uuid.test(String(request.params.id))) {
        response.status(400).json({ error: "Invalid challenge ID." });
        return;
    }
    await cancelDuelChallenge(response.locals.userId, String(request.params.id));
    response.json({ ok: true });
});

router.post("/queue/join", async (_request, response) => {
    response.json(await joinDuelQueue(response.locals.userId));
});

router.post("/queue/leave", async (_request, response) => {
    await leaveDuelQueue(response.locals.userId);
    response.json({ ok: true });
});

router.get("/:id", async (request, response) => {
    if (!uuid.test(String(request.params.id))) {
        response.status(400).json({ error: "Invalid battle ID." });
        return;
    }
    response.json({ match: await getDuel(response.locals.userId, String(request.params.id)) });
});

router.post("/:id/action", async (request, response) => {
    const { move, slot, revision }: Record<string, unknown> = request.body ?? {};
    if (!uuid.test(String(request.params.id)) || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
        response.status(400).json({ error: "Invalid battle ID or revision." });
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
    response.json({ match: await updateDuel(response.locals.userId, String(request.params.id), revision, action) });
});

router.use((error: unknown, _request: Request, response: Response, next: NextFunction) => {
    if (error instanceof BattleRequestError || error instanceof BattleError) {
        response.status(error instanceof BattleRequestError ? error.status : 400).json({ error: error.message });
        return;
    }
    next(error);
});

export default router;
