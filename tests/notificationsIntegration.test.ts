import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import express from "express";
import * as webPush from "web-push";
vi.mock("web-push", async importOriginal => ({ ...await importOriginal<typeof import("web-push")>(), sendNotification: vi.fn() }));

const session = vi.hoisted(() => ({ user: null as string | null }));
vi.mock("../src/web/auth.js", () => ({ loadSession: async () => session.user ? { id: session.user } : null }));
const databaseUrl = process.env.NOTIFICATION_TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("notification inbox on PostgreSQL", () => {
    let db: typeof import("../src/core/database.js");
    let notifications: typeof import("../src/game/players/notifications.js");
    let server: Server;
    let base: string;
    const user = `notifications-${randomUUID()}`;
    const other = `notifications-${randomUUID()}`;
    const request = (path: string, body?: unknown) => fetch(`${base}${path}`, body === undefined ? {} : {
        method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" }, body: JSON.stringify(body),
    });

    beforeAll(async () => {
        process.env.POSTGRES_URL = databaseUrl;
        process.env.REDIS_URL = "redis://127.0.0.1:6379";
        const keys = webPush.generateVAPIDKeys();
        process.env.WEB_PUSH_PUBLIC_KEY = keys.publicKey;
        process.env.WEB_PUSH_PRIVATE_KEY = keys.privateKey;
        process.env.WEB_PUSH_SUBJECT = "mailto:test@example.com";
        db = await import("../src/core/database.js");
        notifications = await import("../src/game/players/notifications.js");
        await db.initDatabase();
        const router = (await import("../src/api/routes/notifications.js")).default;
        const app = express();
        app.use("/api/notifications", router);
        server = app.listen(0, "127.0.0.1");
        await new Promise<void>(resolve => server.once("listening", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing test server address");
        base = `http://127.0.0.1:${address.port}/api/notifications`;
    });
    afterAll(async () => {
        if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        if (db) {
            await db.pool.query("DELETE FROM notification_preferences WHERE user_id = ANY($1::text[])", [[user, other]]);
            await db.pool.query("DELETE FROM notifications WHERE user_id = ANY($1::text[])", [[user, other]]);
            await db.pool.query("DELETE FROM notification_push_subscriptions WHERE user_id = ANY($1::text[])", [[user, other]]);
            await db.pool.end();
        }
        vi.restoreAllMocks();
        delete process.env.WEB_PUSH_PUBLIC_KEY;
        delete process.env.WEB_PUSH_PRIVATE_KEY;
        delete process.env.WEB_PUSH_SUBJECT;
    });

    test("notification preferences default to inbox and preserve explicit choices", async () => {
        session.user = user;
        const defaults = await (await request("/preferences")).json();
        expect(Object.values(defaults.preferences)).toEqual(notifications.notificationTypes.map(() => "inbox"));
        expect((await request("/preferences", { type: "auction_bid", mode: "invalid" })).status).toBe(400);
        await notifications.createEventNotification(db.pool, user, "auction_bid", "Bid", "A bid arrived", "/store");
        expect((await (await request("")).json()).notifications[0].title).toBe("Bid");
        expect((await db.pool.query("SELECT * FROM notification_push_queue")).rows).toHaveLength(0);
        await request("/preferences", { type: "auction_bid", mode: "off" });
        await notifications.createEventNotification(db.pool, user, "auction_bid", "Disabled", "A bid arrived", "/store");
        expect((await (await request("")).json()).notifications).toHaveLength(1);
        await request("/preferences", { type: "auction_bid", mode: "push" });
        await notifications.createEventNotification(db.pool, user, "auction_bid", "Second bid", "A bid arrived", "/store");
        expect((await db.pool.query("SELECT * FROM notification_push_queue")).rows).toHaveLength(1);
        await request("/preferences", { type: "auction_bid", mode: "inbox" });
        expect((await db.pool.query("SELECT * FROM notification_push_queue")).rows).toHaveLength(0);
        session.user = other;
        expect((await (await request("/preferences")).json()).preferences.auction_bid).toBe("inbox");
        await db.pool.query("DELETE FROM notifications WHERE user_id=$1", [user]);
    });

    test("enabling bank notifications first settles old income without a retroactive alert", async () => {
        session.user = user;
        await request("/preferences", { type: "bank_income", mode: "off" });
        await db.pool.query("INSERT INTO players (id,data) VALUES ($1,'{}')", [user]);
        await db.pool.query("INSERT INTO player_bases (player_id,money) VALUES ($1,1000)", [user]);
        await db.pool.query(`INSERT INTO base_buildings (player_id,slot,kind,ready_at,last_paid_at)
            VALUES ($1,1,'bank',clock_timestamp()-interval '3 days',clock_timestamp()-interval '2 days')`, [user]);
        expect((await request("/preferences", { type: "bank_income", mode: "inbox" })).status).toBe(200);
        expect((await db.pool.query("SELECT money FROM player_bases WHERE player_id=$1", [user])).rows[0].money).toBe(1020);
        expect((await db.pool.query("SELECT id FROM notifications WHERE user_id=$1 AND title='Bank income'", [user])).rows).toHaveLength(0);
        await db.pool.query("UPDATE notification_preferences SET enabled_at=clock_timestamp()-interval '2 days' WHERE user_id=$1 AND type='bank_income'", [user]);
        await db.pool.query("UPDATE base_buildings SET last_paid_at=clock_timestamp()-interval '1 day 1 minute' WHERE player_id=$1", [user]);
        await (await import("../src/game/base/baseStorage.js")).tickBaseIncome();
        expect((await db.pool.query("SELECT message FROM notifications WHERE user_id=$1 AND title='Bank income'", [user])).rows)
            .toEqual([{ message: "Your bank generated $10 in income." }]);
        await db.pool.query("DELETE FROM base_buildings WHERE player_id=$1", [user]);
        await db.pool.query("DELETE FROM player_bases WHERE player_id=$1", [user]);
        await db.pool.query("DELETE FROM players WHERE id=$1", [user]);
        await db.pool.query("DELETE FROM notifications WHERE user_id=$1", [user]);
    });

    test("isolates users, paginates, and marks one or all notifications read", async () => {
        session.user = null;
        expect((await request("")).status).toBe(401);
        session.user = user;
        for (let i = 0; i < 32; i++) await notifications.createNotification(user, `Title ${i}`, "Message", "/profile");
        await notifications.createNotification(other, "Private", "Other user", "/profile");
        await expect(notifications.createNotification(user, "Bad", "Link", "//evil.example")).rejects.toThrow("Invalid notification");
        const page = await (await request("")).json();
        expect(page.notifications).toHaveLength(30);
        expect(page.unread).toBe(32);
        expect(page.hasMore).toBe(true);
        const next = await (await request(`?before=${page.notifications.at(-1).id}`)).json();
        expect(next.notifications).toHaveLength(2);
        expect(next.hasMore).toBe(false);
        expect((await request("?before=9999999999999999999")).status).toBe(400);
        expect((await request(`/${page.notifications[0].id}/read`, {})).status).toBe(200);
        expect((await (await request("")).json()).unread).toBe(31);
        session.user = other;
        expect((await request(`/${page.notifications[0].id}/read`, {})).status).toBe(404);
        expect((await (await request("")).json()).notifications[0].title).toBe("Private");
        session.user = user;
        expect((await fetch(`${base}/read-all`, { method: "POST" })).status).toBe(400);
        expect((await request("/read-all", {})).status).toBe(200);
        expect((await (await request("")).json()).unread).toBe(0);
    });

    test("registers private device subscriptions and sends a generic manual push", async () => {
        session.user = user;
        const ecdh = createECDH("prime256v1");
        ecdh.generateKeys();
        const subscription = { endpoint: "https://fcm.googleapis.com/fcm/send/test", keys: {
            p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url"),
        } };
        expect((await request("/push/subscribe", { ...subscription, endpoint: "https://127.0.0.1/private" })).status).toBe(400);
        expect((await request("/push/subscribe", subscription)).status).toBe(200);
        expect((await (await request("/push")).json()).endpoints).toEqual([subscription.endpoint]);
        const send = vi.mocked(webPush.sendNotification).mockResolvedValue({ statusCode: 201, body: "", headers: {} });
        await notifications.deliverNotificationPush(user);
        expect(send).toHaveBeenCalledOnce();
        expect(JSON.parse(String(send.mock.calls[0][1]))).toEqual({ title: "Prestigious", body: "You have a new notification." });
        session.user = other;
        expect((await (await request("/push")).json()).endpoints).toEqual([]);
        await request("/push/unsubscribe", { endpoint: subscription.endpoint });
        session.user = user;
        expect((await (await request("/push")).json()).endpoints).toEqual([subscription.endpoint]);
        send.mockRejectedValueOnce(new webPush.WebPushError("temporary", 503, {}, "", subscription.endpoint));
        await expect(notifications.deliverNotificationPush(user)).rejects.toThrow("Failed to deliver Web Push notifications");
        expect((await (await request("/push")).json()).endpoints).toEqual([subscription.endpoint]);
        send.mockRejectedValueOnce(new webPush.WebPushError("expired", 410, {}, "", subscription.endpoint));
        await notifications.deliverNotificationPush(user);
        expect((await (await request("/push")).json()).endpoints).toEqual([]);
    });
});
