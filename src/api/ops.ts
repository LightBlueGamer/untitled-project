import { Router } from "express";
import { pushConfiguration, validPushSubscription } from "../game/players/notifications.js";
import { statusReport } from "../core/statusMonitor.js";
import { deleteOpsSubscription, listOpsEvents, opsSubscriptionEndpoints, recordOpsEvent, saveOpsSubscription } from "../core/opsEvents.js";

const router = Router();

router.get("/events", async (request, response) => {
    const before = typeof request.query.before === "string" && /^\d{1,18}$/.test(request.query.before) ? request.query.before : null;
    response.json(await listOpsEvents(before, request.query.level === "error"));
});

router.get("/status", async (_request, response) => {
    response.json(await statusReport(true));
});

router.get("/push", async (_request, response) => {
    const config = pushConfiguration();
    response.json({ publicKey: config?.publicKey ?? null, endpoints: await opsSubscriptionEndpoints(response.locals.userId) });
});

router.post("/push/subscribe", async (request, response) => {
    if (!pushConfiguration()) { response.status(503).json({ error: "Push notifications are not configured." }); return; }
    if (!validPushSubscription(request.body)) { response.status(400).json({ error: "Invalid or unsupported push subscription." }); return; }
    await saveOpsSubscription(response.locals.userId, request.body);
    response.json({ ok: true });
});

router.post("/push/unsubscribe", async (request, response) => {
    const endpoint: unknown = request.body?.endpoint;
    if (typeof endpoint !== "string" || endpoint.length > 2048) { response.status(400).json({ error: "Invalid subscription." }); return; }
    await deleteOpsSubscription(response.locals.userId, endpoint);
    response.json({ ok: true });
});

router.post("/test", async (_request, response) => {
    await recordOpsEvent({ source: "app", kind: "test", title: "Test alert", body: "Push notifications are working." });
    response.json({ ok: true });
});

export default router;
