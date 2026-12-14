import { json, Router, type ErrorRequestHandler } from "express";
import { loadSession } from "../../web/auth.js";
import { searchDuelPlayers } from "../../game/companions/companionDuelStorage.js";
import { companionImageUrl, companionThumbnailUrl } from "../../resources/companionImages.js";
import {
    TradeError, acceptTrade, addTradeAsset, cancelTrade, claimTradeAsset, confirmTrade, createTrade,
    getTrade, listTrades, removeTradeAsset, setTradeReady, tradeInventory,
} from "../../game/economy/tradeStorage.js";

const router = Router();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const assetKinds = ["item", "companion", "lootbox", "boost", "money"] as const;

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

router.get("/", async (_request, response) => { response.json(await listTrades(response.locals.userId)); });
router.get("/inventory", async (_request, response) => {
    const assets = await tradeInventory(response.locals.userId);
    response.json({ assets: assets.map(asset => {
        if (asset.kind !== "companion" || !("traits" in asset) || typeof asset.traits !== "object"
            || !asset.traits || !("gender" in asset.traits)) return asset;
        const gender = asset.traits.gender === "M" || asset.traits.gender === "F" ? asset.traits.gender : undefined;
        const imageUrl = companionImageUrl(asset.key, gender);
        const thumbnailUrl = imageUrl && companionThumbnailUrl(asset.key, gender);
        return imageUrl ? { ...asset, imageUrl, ...(thumbnailUrl ? { thumbnailUrl } : {}) } : asset;
    }) });
});
router.get("/players", async (request, response) => {
    if (typeof request.query.search !== "string" || !request.query.search.trim() || request.query.search.length > 100)
        throw new TradeError("Enter a player name or ID.");
    response.json({ players: await searchDuelPlayers(response.locals.userId, request.query.search) });
});
router.post("/", async (request, response) => {
    if (typeof request.body?.opponent !== "string" || !request.body.opponent || request.body.opponent.length > 100)
        throw new TradeError("Choose a player.");
    response.status(201).json({ id: await createTrade(response.locals.userId, request.body.opponent) });
});
router.post("/claims/:assetId", async (request, response) => {
    await claimTradeAsset(response.locals.userId, request.params.assetId);
    response.json({ ok: true });
});
router.use("/:id", (request, _response, next) => {
    if (!uuid.test(request.params.id)) return next(new TradeError("Invalid trade ID."));
    next();
});
router.get("/:id", async (request, response) => {
    const trade = await getTrade(response.locals.userId, request.params.id);
    response.json({ trade: { ...trade, assets: trade.assets.map(asset => {
        if (asset.kind !== "companion") return asset;
        const copy = asset.details.companion;
        const gender = typeof copy === "object" && copy && "gender" in copy && (copy.gender === "M" || copy.gender === "F")
            ? copy.gender : undefined;
        const imageUrl = companionImageUrl(asset.key, gender);
        const thumbnailUrl = imageUrl && companionThumbnailUrl(asset.key, gender);
        return imageUrl ? { ...asset, imageUrl, ...(thumbnailUrl ? { thumbnailUrl } : {}) } : asset;
    }) } });
});
router.post("/:id/accept", async (request, response) => {
    await acceptTrade(response.locals.userId, request.params.id); response.json({ ok: true });
});
router.post("/:id/cancel", async (request, response) => {
    await cancelTrade(response.locals.userId, request.params.id); response.json({ ok: true });
});
router.post("/:id/:action", async (request, response) => {
    const { revision } = request.body ?? {};
    if (!Number.isSafeInteger(revision) || revision < 0) throw new TradeError("Invalid trade revision.");
    const user = response.locals.userId;
    const id = request.params.id;
    if (request.params.action === "ready") await setTradeReady(user, id, revision);
    else if (request.params.action === "confirm") await confirmTrade(user, id, revision);
    else if (request.params.action === "remove") {
        if (typeof request.body.assetId !== "string" || !/^[1-9]\d*$/.test(request.body.assetId)) throw new TradeError("Invalid asset ID.");
        await removeTradeAsset(user, id, revision, request.body.assetId);
    } else if (request.params.action === "add") {
        const { kind, key, quantity } = request.body;
        if (typeof kind !== "string" || !assetKinds.some(entry => entry === kind) || typeof key !== "string")
            throw new TradeError("Choose a valid asset.");
        const validKind = assetKinds.find(entry => entry === kind);
        if (!validKind) throw new TradeError("Choose a valid asset.");
        await addTradeAsset(user, id, revision, { kind: validKind, key, quantity });
    } else throw new TradeError("Unknown trade action.", 404);
    response.json({ ok: true });
});
const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
    if (error instanceof TradeError) { response.status(error.status).json({ error: error.message }); return; }
    console.error("Trade request failed:", error);
    response.status(500).json({ error: "Trade request failed. Please try again." });
};
router.use(errorHandler);
export default router;
