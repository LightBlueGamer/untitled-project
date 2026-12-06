import { json, Router, type ErrorRequestHandler } from "express";
import { loadSession } from "../../web/auth.js";
import { accelerateBaseEgg, BaseError, breedBaseCompanions, changeBaseBuilding, changeBaseFarm, getBase, transferBase } from "../../game/base/baseStorage.js";

const router = Router();

router.use(async (request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    const user = await loadSession(request.headers.cookie);
    if (!user) { response.status(401).json({ error: "Login required." }); return; }
    if (request.method !== "GET" && (!request.is("application/json") || request.get("X-Requested-With") !== "XMLHttpRequest")) {
        response.status(400).json({ error: "JSON and X-Requested-With are required." }); return;
    }
    response.locals.userId = user.id;
    next();
}, json({ limit: "4kb" }));

router.get("/", async (_request, response) => {
    response.json(await getBase(response.locals.userId));
});

router.post("/transfer", async (request, response) => {
    const { direction, kind, key, quantity } = request.body ?? {};
    if ((direction !== "deposit" && direction !== "withdraw")
        || (kind !== "item" && kind !== "money" && kind !== "companion")
        || typeof key !== "string" || !Number.isSafeInteger(quantity)) throw new BaseError("Invalid transfer.");
    await transferBase(response.locals.userId, { direction, kind, key, quantity });
    response.json({ ok: true });
});

router.post("/building", async (request, response) => {
    const { action, slot, kind } = request.body ?? {};
    if ((action !== "build" && action !== "demolish") || !Number.isInteger(slot) || typeof kind !== "string") {
        throw new BaseError("Invalid building request.");
    }
    await changeBaseBuilding(response.locals.userId, action, slot, kind);
    response.json({ ok: true });
});

router.post("/breeding", async (request, response) => {
    const { maleId, femaleId } = request.body ?? {};
    if (typeof maleId !== "string" || typeof femaleId !== "string") throw new BaseError("Choose one male and one female companion.");
    response.json({ ok: true, ...await breedBaseCompanions(response.locals.userId, maleId, femaleId) });
});

router.post("/farm", async (request, response) => {
    const { action, seed } = request.body ?? {};
    if ((action !== "plant" && action !== "harvest") || (action === "plant" && typeof seed !== "string")) {
        throw new BaseError("Invalid farm request.");
    }
    response.json({ ok: true, ...await changeBaseFarm(response.locals.userId, action, seed) });
});

router.post("/egg", async (request, response) => {
    const { eggId, itemKey } = request.body ?? {};
    if (typeof eggId !== "string" || typeof itemKey !== "string") throw new BaseError("Choose an egg and a Hatch Crystal.");
    await accelerateBaseEgg(response.locals.userId, eggId, itemKey);
    response.json({ ok: true });
});

const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
    if (error instanceof BaseError) { response.status(error.status).json({ error: error.message }); return; }
    console.error("Base request failed:", error);
    response.status(500).json({ error: "Base request failed. Please try again." });
};
router.use(errorHandler);
export default router;
