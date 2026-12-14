import { json, Router, type ErrorRequestHandler } from "express";
import { getPool } from "../../core/database.js";
import { ensureNotificationPreferences, notificationTypes, pushConfiguration, validPushSubscription } from "../../game/players/notifications.js";
import { loadSession } from "../../web/auth.js";
import { settleBankBeforeEnabling } from "../../game/base/baseStorage.js";

const router = Router();
const validId = (value: string) => /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;
router.use(async (request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    const user = await loadSession(request.headers.cookie);
    if (!user) { response.status(401).json({ error: "Login required." }); return; }
    await ensureNotificationPreferences(user.id);
    response.locals.userId = user.id;
    next();
});

router.get("/", async (request, response) => {
    const before = request.query.before;
    if (before !== undefined && (typeof before !== "string" || !validId(before))) {
        response.status(400).json({ error: "Invalid notification cursor." }); return;
    }
    const pool = getPool();
    const [items, unread] = await Promise.all([
        pool.query("SELECT id::text,title,message,link,created_at,read_at FROM notifications WHERE user_id=$1 AND ($2::bigint IS NULL OR id < $2::bigint) ORDER BY notifications.id DESC LIMIT 31",
            [response.locals.userId, before ?? null]),
        pool.query<{ count: string }>("SELECT count(*)::text AS count FROM notifications WHERE user_id=$1 AND read_at IS NULL", [response.locals.userId]),
    ]);
    response.json({ notifications: items.rows.slice(0, 30), hasMore: items.rows.length > 30, unread: Number(unread.rows[0].count) });
});

router.get("/push", async (_request, response) => {
    const config = pushConfiguration();
    const result = await getPool().query<{ endpoint: string }>(
        "SELECT endpoint FROM notification_push_subscriptions WHERE user_id=$1", [response.locals.userId],
    );
    response.json({ publicKey: config?.publicKey ?? null, endpoints: result.rows.map(row => row.endpoint) });
});

router.get("/preferences", async (_request, response) => {
    const result = await getPool().query<{ type: string; mode: string }>(
        "SELECT type,mode FROM notification_preferences WHERE user_id=$1", [response.locals.userId],
    );
    response.json({ preferences: Object.fromEntries(notificationTypes.map(type =>
        [type, result.rows.find(row => row.type === type)?.mode ?? "inbox"])) });
});

router.use((request, response, next) => {
    if (!request.is("application/json") || request.get("X-Requested-With") !== "XMLHttpRequest") {
        response.status(400).json({ error: "JSON and X-Requested-With are required." }); return;
    }
    next();
}, json({ limit: "8kb" }));

router.post("/preferences", async (request, response) => {
    const { type, mode } = request.body ?? {};
    if (typeof type !== "string" || !notificationTypes.some(candidate => candidate === type) ||
        !["off", "inbox", "push"].includes(mode)) {
        response.status(400).json({ error: "Invalid notification preference." }); return;
    }
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        if (type === "bank_income" && mode !== "off") {
            const current = await client.query<{ mode: string }>(
                "SELECT mode FROM notification_preferences WHERE user_id=$1 AND type=$2", [response.locals.userId, type],
            );
            if (!current.rows[0] || current.rows[0].mode === "off") await settleBankBeforeEnabling(client, response.locals.userId);
        }
        await client.query(`INSERT INTO notification_preferences (user_id,type,mode) VALUES ($1,$2,$3)
            ON CONFLICT (user_id,type) DO UPDATE SET mode=EXCLUDED.mode,
                enabled_at=CASE WHEN notification_preferences.mode='off' AND EXCLUDED.mode<>'off'
                    THEN clock_timestamp() ELSE notification_preferences.enabled_at END`,
        [response.locals.userId, type, mode]);
        if (mode !== "push") {
            await client.query(`DELETE FROM notification_push_queue q USING notifications n
                WHERE q.notification_id=n.id AND n.user_id=$1 AND q.type=$2`, [response.locals.userId, type]);
        }
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
    response.json({ type, mode });
});

router.post("/read-all", async (_request, response) => {
    await getPool().query("UPDATE notifications SET read_at=clock_timestamp() WHERE user_id=$1 AND read_at IS NULL", [response.locals.userId]);
    response.json({ ok: true });
});
router.post("/:id/read", async (request, response) => {
    if (!validId(request.params.id)) { response.status(400).json({ error: "Invalid notification." }); return; }
    const result = await getPool().query("UPDATE notifications SET read_at=COALESCE(read_at,clock_timestamp()) WHERE user_id=$1 AND id=$2::bigint RETURNING id", [response.locals.userId, request.params.id]);
    if (!result.rows.length) { response.status(404).json({ error: "Notification not found." }); return; }
    response.json({ ok: true });
});
router.post("/push/subscribe", async (request, response) => {
    if (!pushConfiguration()) { response.status(503).json({ error: "Device notifications are not configured." }); return; }
    if (!validPushSubscription(request.body)) { response.status(400).json({ error: "Invalid or unsupported push subscription." }); return; }
    const { endpoint, keys } = request.body;
    await getPool().query(`INSERT INTO notification_push_subscriptions (endpoint,user_id,p256dh,auth) VALUES ($1,$2,$3,$4)
        ON CONFLICT (endpoint) DO UPDATE SET user_id=EXCLUDED.user_id,p256dh=EXCLUDED.p256dh,auth=EXCLUDED.auth`,
    [endpoint, response.locals.userId, keys.p256dh, keys.auth]);
    response.json({ ok: true });
});
router.post("/push/unsubscribe", async (request, response) => {
    const endpoint = request.body?.endpoint;
    if (typeof endpoint !== "string" || endpoint.length > 2048) { response.status(400).json({ error: "Invalid subscription." }); return; }
    await getPool().query("DELETE FROM notification_push_subscriptions WHERE endpoint=$1 AND user_id=$2", [endpoint, response.locals.userId]);
    response.json({ ok: true });
});

const handleError: ErrorRequestHandler = (error, _request, response, _next) => {
    console.error("Notification request failed:", error);
    response.status(500).json({ error: "Could not process notifications. Please try again." });
};
router.use(handleError);
export default router;
