import { json, Router } from "express";
import { createClientErrorAlerts, parseClientError } from "../core/clientErrors.js";
import { recordOpsEvent } from "../core/opsEvents.js";
import { rateLimit } from "../web/rateLimit.js";

const router = Router();
const nextAlert = createClientErrorAlerts();

router.post("/", rateLimit({ name: "client-errors", limit: 10, windowSeconds: 60, by: "ip", methods: "all" }),
    json({ limit: "16kb" }), async (request, response) => {
        const report = parseClientError(request.body);
        if (!report) { response.status(400).json({ error: "Invalid error report." }); return; }
        const alert = nextAlert(report);
        if (alert) await recordOpsEvent(alert);
        response.status(204).end();
    });

export default router;
