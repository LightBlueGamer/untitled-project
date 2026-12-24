import * as webPush from "web-push";
import { getPool } from "./database.js";
import { pushConfiguration, type PushSubscriptionData } from "../game/players/notifications.js";

export type OpsLevel = "info" | "error";

export interface OpsEventInput {
    source: string;
    kind: string;
    level?: OpsLevel;
    title: string;
    body?: string;
}

export interface OpsEventRow {
    id: string;
    created_at: Date;
    source: string;
    kind: string;
    level: OpsLevel;
    title: string;
    body: string;
    push: boolean;
}

const ERROR_REPEAT_MS = 10 * 60_000;
const PUSH_MAX_AGE_MS = 6 * 60 * 60_000;
const recentErrors = new Map<string, number>();

export function shouldRecordOpsEvent(input: OpsEventInput, now = Date.now()): boolean {
    if (input.level !== "error") return true;
    const key = `${input.source}\n${input.title}`;
    const last = recentErrors.get(key);
    if (last !== undefined && now - last < ERROR_REPEAT_MS) return false;
    recentErrors.set(key, now);
    if (recentErrors.size > 500) {
        for (const [entry, time] of recentErrors) if (now - time >= ERROR_REPEAT_MS) recentErrors.delete(entry);
    }
    return true;
}

export function describeError(error: unknown): string {
    if (error instanceof Error) return error.stack ?? `${error.name}: ${error.message}`;
    return String(error);
}

export async function recordOpsEvent(input: OpsEventInput): Promise<void> {
    if (!shouldRecordOpsEvent(input)) return;
    try {
        await getPool().query("INSERT INTO ops_events (source,kind,level,title,body) VALUES ($1,$2,$3,$4,$5)", [
            input.source.slice(0, 40), input.kind.slice(0, 40), input.level ?? "info",
            input.title.slice(0, 200), (input.body ?? "").slice(0, 4000),
        ]);
    } catch (error) {
        console.error("Failed to record ops event:", error);
    }
}

export function opsPushPayload(event: Pick<OpsEventRow, "id" | "level" | "title" | "body">): { title: string; body: string; tag: string; url: string } {
    const firstLine = event.body.split("\n", 1)[0].trim();
    return {
        title: event.level === "error" ? `Error: ${event.title}` : event.title,
        body: firstLine.length > 180 ? `${firstLine.slice(0, 177)}...` : firstLine,
        tag: `ops-${event.id}`,
        url: "/ops",
    };
}

export async function listOpsEvents(before: string | null, errorsOnly: boolean): Promise<{
    events: OpsEventRow[]; hasMore: boolean; lastBackup: { kind: string; created_at: Date } | null; errors24h: number;
}> {
    const pool = getPool();
    const [events, lastBackup, errors] = await Promise.all([
        pool.query<OpsEventRow>(`SELECT id::text,created_at,source,kind,level,title,body,push FROM ops_events
            WHERE ($1::bigint IS NULL OR id < $1::bigint) AND (NOT $2::boolean OR level = 'error')
            ORDER BY ops_events.id DESC LIMIT 51`, [before, errorsOnly]),
        pool.query<{ kind: string; created_at: Date }>(`SELECT kind,created_at FROM ops_events
            WHERE source = 'backup' AND kind <> 'backup_start' ORDER BY id DESC LIMIT 1`),
        pool.query<{ count: string }>("SELECT count(*)::text AS count FROM ops_events WHERE level = 'error' AND created_at > now() - interval '24 hours'"),
    ]);
    return {
        events: events.rows.slice(0, 50),
        hasMore: events.rows.length > 50,
        lastBackup: lastBackup.rows[0] ?? null,
        errors24h: Number(errors.rows[0].count),
    };
}

export async function saveOpsSubscription(userId: string, subscription: PushSubscriptionData): Promise<void> {
    await getPool().query(`INSERT INTO ops_push_subscriptions (endpoint,user_id,p256dh,auth) VALUES ($1,$2,$3,$4)
        ON CONFLICT (endpoint) DO UPDATE SET user_id=EXCLUDED.user_id,p256dh=EXCLUDED.p256dh,auth=EXCLUDED.auth`,
    [subscription.endpoint, userId, subscription.keys.p256dh, subscription.keys.auth]);
}

export async function deleteOpsSubscription(userId: string, endpoint: string): Promise<void> {
    await getPool().query("DELETE FROM ops_push_subscriptions WHERE endpoint=$1 AND user_id=$2", [endpoint, userId]);
}

export async function opsSubscriptionEndpoints(userId: string): Promise<string[]> {
    const result = await getPool().query<{ endpoint: string }>("SELECT endpoint FROM ops_push_subscriptions WHERE user_id=$1", [userId]);
    return result.rows.map(row => row.endpoint);
}

export async function tickOpsPush(now = Date.now()): Promise<void> {
    const client = await getPool().connect();
    const failures: unknown[] = [];
    try {
        await client.query("BEGIN");
        const events = await client.query<OpsEventRow>(`SELECT id::text,created_at,level,title,body FROM ops_events
            WHERE push AND pushed_at IS NULL ORDER BY ops_events.id LIMIT 20 FOR UPDATE SKIP LOCKED`);
        if (events.rows.length) {
            const subscriptions = await client.query<{ endpoint: string; p256dh: string; auth: string }>(
                "SELECT endpoint,p256dh,auth FROM ops_push_subscriptions ORDER BY endpoint");
            const gone = new Set<string>();
            if (subscriptions.rows.length && pushConfiguration()) {
                for (const event of events.rows) {
                    if (now - event.created_at.getTime() > PUSH_MAX_AGE_MS) continue;
                    const payload = JSON.stringify(opsPushPayload(event));
                    for (const subscription of subscriptions.rows) {
                        if (gone.has(subscription.endpoint)) continue;
                        try {
                            await webPush.sendNotification({ endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
                                payload, { TTL: PUSH_MAX_AGE_MS / 1000, timeout: 10_000, urgency: "high" });
                        } catch (error) {
                            if (error instanceof webPush.WebPushError && (error.statusCode === 404 || error.statusCode === 410)) {
                                gone.add(subscription.endpoint);
                            } else {
                                failures.push(error);
                            }
                        }
                    }
                }
            }
            if (gone.size) await client.query("DELETE FROM ops_push_subscriptions WHERE endpoint = ANY($1::text[])", [[...gone]]);
            await client.query("UPDATE ops_events SET pushed_at = now() WHERE id = ANY($1::bigint[])", [events.rows.map(event => event.id)]);
        }
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
    } finally {
        client.release();
    }
    if (failures.length) throw new AggregateError(failures, "Failed to deliver ops alerts");
}

export async function pruneOpsEvents(): Promise<void> {
    await getPool().query("DELETE FROM ops_events WHERE created_at < now() - interval '90 days'");
}
