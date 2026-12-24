import type { PoolClient } from "pg";
import * as webPush from "web-push";
import { getPool } from "../../core/database.js";
import { ADVISORY_LOCKS } from "../../core/advisoryLocks.js";
import { notDeletedPlayer } from "./deletedPlayers.js";

export const notificationTypes = [
    "shop_restock", "auction_bid", "auction_host_end", "auction_participant_end", "auction_outbid",
    "auction_reminder_5", "auction_reminder_15", "auction_reminder_60", "scavenge_ready",
    "building_complete", "farm_ready", "bank_income", "egg_hatched", "recipe_ready", "weekly_recap",
] as const;
export type NotificationType = typeof notificationTypes[number];
export type NotificationMode = "off" | "inbox" | "push";

export async function initializeNotifications(client: Pick<PoolClient, "query"> = getPool()): Promise<void> {
    await client.query(`
        CREATE TABLE IF NOT EXISTS notifications (
            id BIGSERIAL PRIMARY KEY,
            user_id TEXT NOT NULL,
            title TEXT NOT NULL,
            message TEXT NOT NULL,
            link TEXT NOT NULL DEFAULT '/notifications',
            created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
            read_at TIMESTAMPTZ
        );
        CREATE INDEX IF NOT EXISTS notifications_user_id_idx ON notifications (user_id, id DESC);
        CREATE TABLE IF NOT EXISTS notification_push_subscriptions (
            endpoint TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            p256dh TEXT NOT NULL,
            auth TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
        );
        CREATE INDEX IF NOT EXISTS notification_push_user_idx ON notification_push_subscriptions (user_id);
        CREATE TABLE IF NOT EXISTS notification_preferences (
            user_id TEXT NOT NULL, type TEXT NOT NULL,
            mode TEXT NOT NULL CHECK (mode IN ('off', 'inbox', 'push')),
            enabled_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
            PRIMARY KEY (user_id, type)
        );
        CREATE INDEX IF NOT EXISTS notification_preferences_active_idx
            ON notification_preferences (type,user_id) WHERE mode<>'off';
        CREATE TABLE IF NOT EXISTS notification_default_types (type TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS notification_preference_users (user_id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS notification_push_queue (
            notification_id BIGINT PRIMARY KEY REFERENCES notifications(id) ON DELETE CASCADE,
            type TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
            next_attempt TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
            delivered_endpoints TEXT[] NOT NULL DEFAULT '{}',
            not_after TIMESTAMPTZ
        );
        ALTER TABLE notification_push_queue ADD COLUMN IF NOT EXISTS delivered_endpoints TEXT[] NOT NULL DEFAULT '{}';
        ALTER TABLE notification_push_queue ADD COLUMN IF NOT EXISTS not_after TIMESTAMPTZ;
        CREATE INDEX IF NOT EXISTS notification_push_queue_due_idx ON notification_push_queue (next_attempt,notification_id);
        CREATE TABLE IF NOT EXISTS notification_timers (
            user_id TEXT NOT NULL, type TEXT NOT NULL, event_key TEXT NOT NULL,
            occurrence TIMESTAMPTZ NOT NULL,
            PRIMARY KEY (user_id,type,event_key)
        );
        CREATE OR REPLACE FUNCTION initialize_player_notification_preferences() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            INSERT INTO notification_preference_users (user_id) VALUES (NEW.id) ON CONFLICT DO NOTHING;
            INSERT INTO notification_preferences (user_id,type,mode)
                SELECT NEW.id,type,'inbox' FROM notification_default_types ON CONFLICT DO NOTHING;
            RETURN NEW;
        END $$;
        DO $$ BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='initialize_player_notification_preferences'
                AND tgrelid='players'::regclass AND NOT tgisinternal) THEN
                CREATE TRIGGER initialize_player_notification_preferences AFTER INSERT ON players
                    FOR EACH ROW EXECUTE FUNCTION initialize_player_notification_preferences();
            END IF;
        END $$;
    `);
    await client.query("INSERT INTO notification_default_types (type) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING", [notificationTypes]);
    await client.query(`INSERT INTO notification_preference_users (user_id)
        SELECT id FROM players WHERE ${notDeletedPlayer()} UNION SELECT user_id FROM notification_preferences ON CONFLICT DO NOTHING`);
    await client.query(`INSERT INTO notification_preferences (user_id,type,mode)
        SELECT users.user_id,types.type,'inbox' FROM notification_preference_users users
        CROSS JOIN notification_default_types types ON CONFLICT DO NOTHING`);
}

export async function ensureNotificationPreferences(userId: string): Promise<void> {
    await getPool().query(`WITH registered AS (
        INSERT INTO notification_preference_users (user_id) VALUES ($1)
        ON CONFLICT DO NOTHING RETURNING user_id
    )
    INSERT INTO notification_preferences (user_id,type,mode)
    SELECT registered.user_id,types.type,'inbox' FROM registered CROSS JOIN notification_default_types types
    ON CONFLICT DO NOTHING`, [userId]);
}

export function pushConfiguration(): { publicKey: string; privateKey: string; subject: string } | null {
    const publicKey = process.env.WEB_PUSH_PUBLIC_KEY;
    const privateKey = process.env.WEB_PUSH_PRIVATE_KEY;
    const subject = process.env.WEB_PUSH_SUBJECT;
    if (!publicKey && !privateKey && !subject) return null;
    if (!publicKey || !privateKey || !subject) throw new Error("All WEB_PUSH configuration variables must be set together");
    webPush.setVapidDetails(subject, publicKey, privateKey);
    return { publicKey, privateKey, subject };
}

export interface PushSubscriptionData {
    endpoint: string;
    keys: { p256dh: string; auth: string };
}

export function validPushSubscription(value: unknown): value is PushSubscriptionData {
    if (!value || typeof value !== "object" || !("endpoint" in value) || !("keys" in value)) return false;
    if (typeof value.endpoint !== "string" || value.endpoint.length > 2048 || !value.keys || typeof value.keys !== "object") return false;
    const keys = value.keys;
    if (!("p256dh" in keys) || !("auth" in keys) || typeof keys.p256dh !== "string" || typeof keys.auth !== "string") return false;
    if (!/^[A-Za-z0-9_-]{87}$/.test(keys.p256dh) || !/^[A-Za-z0-9_-]{22}$/.test(keys.auth)) return false;
    try {
        const url = new URL(value.endpoint);
        return url.protocol === "https:" && !url.username && !url.password && !url.port &&
            (url.hostname === "fcm.googleapis.com" || url.hostname === "updates.push.services.mozilla.com" ||
                url.hostname === "web.push.apple.com" || url.hostname.endsWith(".push.apple.com") ||
                url.hostname.endsWith(".notify.windows.com"));
    } catch {
        return false;
    }
}

export async function createNotification(
    userId: string, title: string, message: string, link: string, client: Pick<PoolClient, "query"> = getPool(),
): Promise<void> {
    if (!title.trim() || title.length > 120 || !message.trim() || message.length > 1000 ||
        !link.startsWith("/") || link.startsWith("//") || /[\u0000-\u001f\u007f\\]/.test(link) || link.length > 500) { // eslint-disable-line no-control-regex -- reject control characters in links
        throw new Error("Invalid notification");
    }
    await client.query("INSERT INTO notifications (user_id,title,message,link) VALUES ($1,$2,$3,$4)", [userId, title, message, link]);
}

export async function createEventNotification(
    client: Pick<PoolClient, "query">, userId: string, type: NotificationType,
    title: string, message: string, link: string,
): Promise<void> {
    if (!title.trim() || title.length > 120 || !message.trim() || message.length > 1000 ||
        !link.startsWith("/") || link.startsWith("//") || /[\u0000-\u001f\u007f\\]/.test(link) || link.length > 500) { // eslint-disable-line no-control-regex -- reject control characters in links
        throw new Error("Invalid notification");
    }
    await client.query(`WITH preference AS (
        SELECT mode FROM notification_preferences WHERE user_id=$1 AND type=$2 AND mode<>'off'
    ), created AS (
        INSERT INTO notifications (user_id,title,message,link)
        SELECT $1,$3,$4,$5 FROM preference RETURNING id
    )
    INSERT INTO notification_push_queue (notification_id,type)
    SELECT created.id,$2 FROM created,preference WHERE preference.mode='push'`,
    [userId, type, title, message, link]);
}

export async function tickNotificationPush(): Promise<void> {
    const results = await Promise.allSettled(Array.from({ length: 4 }, async () => {
        for (let i = 0; i < 25; i++) {
            if (!await deliverQueuedPush()) return;
        }
    }));
    const failures = results.filter(result => result.status === "rejected").map(result => result.reason);
    if (failures.length) throw new AggregateError(failures, "Notification delivery workers failed");
}

async function deliverQueuedPush(): Promise<boolean> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const result = await client.query<{ id: string; user_id: string; title: string; message: string; mode: NotificationMode | null; delivered_endpoints: string[]; not_after: Date | null; expired: boolean }>(
            `SELECT q.notification_id::text AS id,n.user_id,n.title,n.message,p.mode,q.delivered_endpoints,q.not_after,
                COALESCE(q.not_after<=clock_timestamp(),false) AS expired FROM notification_push_queue q
             JOIN notifications n ON n.id=q.notification_id
             LEFT JOIN notification_preferences p ON p.user_id=n.user_id AND p.type=q.type
             WHERE q.next_attempt<=clock_timestamp()
             ORDER BY q.next_attempt,q.notification_id FOR UPDATE OF q SKIP LOCKED LIMIT 1`,
        );
        const row = result.rows[0];
        if (row) {
            if (row.mode !== "push" || row.expired) {
                await client.query("DELETE FROM notification_push_queue WHERE notification_id=$1", [row.id]);
            } else {
                try {
                    await sendPushToSubscriptions(client, row.user_id, { title: row.title, body: row.message }, row.delivered_endpoints, async endpoint => {
                        await client.query("UPDATE notification_push_queue SET delivered_endpoints=array_append(delivered_endpoints,$2) WHERE notification_id=$1",
                            [row.id, endpoint]);
                    }, row.not_after);
                    await client.query("DELETE FROM notification_push_queue WHERE notification_id=$1", [row.id]);
                } catch (error) {
                    console.error("Could not deliver device notification:", error);
                    await client.query(`UPDATE notification_push_queue SET attempts=attempts+1,
                        next_attempt=clock_timestamp()+interval '5 minutes' WHERE notification_id=$1`, [row.id]);
                }
            }
        }
        await client.query("COMMIT");
        return Boolean(row);
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}

export async function deliverNotificationPush(userId: string): Promise<void> {
    await sendPushToSubscriptions(getPool(), userId, { title: "Prestigious", body: "You have a new notification." }, [], async () => {});
}

async function sendPushToSubscriptions(
    client: Pick<PoolClient, "query">, userId: string, payload: { title: string; body: string },
    delivered: string[], onSuccess: (endpoint: string) => Promise<void>, notAfter: Date | null = null,
): Promise<void> {
    const result = await client.query<{ endpoint: string; p256dh: string; auth: string }>(
        "SELECT endpoint,p256dh,auth FROM notification_push_subscriptions WHERE user_id=$1 ORDER BY endpoint", [userId],
    );
    if (!result.rows.length) return;
    if (!pushConfiguration()) throw new Error("Web Push is not configured");
    const failures: unknown[] = [];
    for (const row of result.rows) {
        if (delivered.includes(row.endpoint)) continue;
        const ttl = notAfter ? Math.min(3600, Math.floor((notAfter.getTime() - Date.now()) / 1000)) : 3600;
        if (ttl <= 0) return;
        try {
            await webPush.sendNotification({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
                JSON.stringify(payload), { TTL: ttl, timeout: 10_000 });
            await onSuccess(row.endpoint);
        } catch (error) {
            if (error instanceof webPush.WebPushError && (error.statusCode === 404 || error.statusCode === 410)) {
                await client.query("DELETE FROM notification_push_subscriptions WHERE endpoint=$1 AND user_id=$2", [row.endpoint, userId]);
            } else {
                failures.push(error);
            }
        }
    }
    if (failures.length) throw new AggregateError(failures, "Failed to deliver Web Push notifications");
}

export async function tickNotificationTimers(): Promise<void> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.auctions]);
        await client.query(`
        WITH clock AS (SELECT clock_timestamp() AS now), candidates AS (
            SELECT s.player_id AS user_id, 'scavenge_ready'::text AS type, 'scavenge'::text AS event_key,
                s.next_scavenge_at AS occurrence, p.mode, 'Scavenging is ready'::text AS title,
                'Your scavenging cooldown is over.'::text AS message, '/profile?tab=items'::text AS link
            FROM player_scavenge_state s JOIN notification_preferences p ON p.user_id=s.player_id AND p.type='scavenge_ready'
            CROSS JOIN clock WHERE p.mode<>'off' AND s.next_scavenge_at BETWEEN p.enabled_at AND clock.now
            UNION ALL
            SELECT b.player_id, 'building_complete', b.slot::text, b.ready_at, p.mode, 'Building complete',
                'Your ' || initcap(b.kind) || ' is complete.', '/profile?tab=base'
            FROM base_buildings b JOIN notification_preferences p ON p.user_id=b.player_id AND p.type='building_complete'
            CROSS JOIN clock WHERE p.mode<>'off' AND b.ready_at BETWEEN p.enabled_at AND clock.now
            UNION ALL
            SELECT f.player_id, 'farm_ready', f.field::text, f.ready_at, p.mode, 'Crop ready',
                'A crop in field ' || f.field || ' is ready to harvest.', '/profile?tab=base'
            FROM base_farm_fields f JOIN notification_preferences p ON p.user_id=f.player_id AND p.type='farm_ready'
            CROSS JOIN clock WHERE p.mode<>'off' AND f.ready_at BETWEEN p.enabled_at AND clock.now
            UNION ALL
            SELECT DISTINCT bids.bidder_id, p.type, a.id::text, a.ends_at, p.mode, 'Auction ending soon',
                'Auction #' || a.id || ' ends in less than ' || times.minutes || ' minutes.',
                '/auction?id=' || a.id
            FROM auctions a JOIN auction_bids bids ON bids.auction_id=a.id
            JOIN notification_preferences p ON p.user_id=bids.bidder_id AND p.mode<>'off'
            JOIN (VALUES ('auction_reminder_5',5),('auction_reminder_15',15),('auction_reminder_60',60)) times(type,minutes) ON p.type=times.type
            CROSS JOIN clock
            WHERE a.status='active' AND a.ends_at>clock.now
                AND a.ends_at - times.minutes * interval '1 minute' BETWEEN p.enabled_at AND clock.now
                AND bids.created_at<=a.ends_at - times.minutes * interval '1 minute'
        ), claimed AS (
            INSERT INTO notification_timers (user_id,type,event_key,occurrence)
            SELECT c.user_id,c.type,c.event_key,c.occurrence FROM candidates c
            WHERE NOT EXISTS (SELECT 1 FROM notification_timers t WHERE t.user_id=c.user_id
                AND t.type=c.type AND t.event_key=c.event_key AND t.occurrence=c.occurrence)
            ON CONFLICT (user_id,type,event_key) DO UPDATE SET occurrence=EXCLUDED.occurrence
                WHERE notification_timers.occurrence IS DISTINCT FROM EXCLUDED.occurrence
            RETURNING user_id,type,event_key,occurrence
        ), created AS (
            INSERT INTO notifications (user_id,title,message,link)
            SELECT c.user_id,c.title,c.message,c.link FROM candidates c JOIN claimed k
                USING (user_id,type,event_key,occurrence)
            RETURNING id,user_id,title,message,link
        )
        INSERT INTO notification_push_queue (notification_id,type,not_after)
        SELECT n.id,c.type,CASE WHEN c.type LIKE 'auction_reminder_%' THEN c.occurrence ELSE NULL END
        FROM created n JOIN candidates c ON c.user_id=n.user_id
            AND EXISTS (SELECT 1 FROM claimed k WHERE k.user_id=c.user_id AND k.type=c.type
                AND k.event_key=c.event_key AND k.occurrence=c.occurrence)
            AND c.title=n.title AND c.message=n.message AND c.link=n.link
        WHERE c.mode='push'
        ON CONFLICT DO NOTHING
    `);
        await client.query(`DELETE FROM notification_timers WHERE type LIKE 'auction_reminder_%'
        AND occurrence<clock_timestamp()-interval '30 days'`);
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}
