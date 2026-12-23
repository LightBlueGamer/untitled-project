import type { PoolClient } from "pg";
import { getCache, getPool } from "./database.js";
import { ADVISORY_LOCKS } from "./advisoryLocks.js";
import { botHeartbeatKey, readBotHeartbeat } from "../admin/adminStatus.js";
import { recordOpsEvent, type OpsEventInput } from "./opsEvents.js";

export const STATUS_DAYS = 90;
const MINUTE_MS = 60_000;
const ALERT_AFTER_MS = 3 * MINUTE_MS;
const MAX_GAP_MINUTES = 14 * 24 * 60;
const BACKUP_OVERDUE_MS = 26 * 60 * MINUTE_MS;
const PROBE_TIMEOUT_MS = 5_000;

export const statusComponents = [
    { id: "website", name: "Website & API", description: "The website, its API and Top.gg vote rewards." },
    { id: "bot", name: "Discord bot", description: "Slash commands, chat rewards and companions on Discord." },
    { id: "database", name: "Database", description: "Saved player data." },
    { id: "cache", name: "Cache", description: "Logins, live updates and rate limits." },
] as const;

export type StatusComponentId = typeof statusComponents[number]["id"];
export type Probes = Record<StatusComponentId, boolean | null>;
export type DayState = "up" | "minor" | "down" | "none";

export interface StatusDay {
    date: string;
    state: DayState;
    detail: string;
}

export interface StatusComponentReport {
    id: string;
    name: string;
    description: string;
    status: "operational" | "down" | "unknown";
    uptime: number | null;
    days: StatusDay[];
}

export interface StatusReport {
    generatedAt: string;
    components: StatusComponentReport[];
}

function withTimeout<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Probe timed out")), PROBE_TIMEOUT_MS);
        Promise.resolve().then(task).then(resolve, reject).finally(() => clearTimeout(timer));
    });
}

export async function probeComponents(now = Date.now()): Promise<Probes> {
    const [database, cache] = await Promise.all([
        withTimeout(() => getPool().query("SELECT 1")).then(() => true, () => false),
        withTimeout(() => getCache().ping()).then(() => true, () => false),
    ]);
    let bot: boolean | null = null;
    if (cache) {
        bot = await withTimeout(() => getCache().get(botHeartbeatKey))
            .then(source => readBotHeartbeat(source, now).ready, () => false);
    }
    return { website: true, bot, database, cache };
}

export function utcDay(time: number): string {
    return new Date(time).toISOString().slice(0, 10);
}

export function splitMinutesByDay(start: number, minutes: number): { day: string; minutes: number }[] {
    const parts: { day: string; minutes: number }[] = [];
    let time = start;
    let remaining = minutes;
    while (remaining > 0) {
        const date = new Date(time);
        const nextDay = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
        const count = Math.min(remaining, Math.max(1, Math.ceil((nextDay - time) / MINUTE_MS)));
        parts.push({ day: utcDay(time), minutes: count });
        time += count * MINUTE_MS;
        remaining -= count;
    }
    return parts;
}

async function addMinutes(client: PoolClient, component: string, day: string, up: number, down: number): Promise<void> {
    await client.query(`INSERT INTO status_daily (component,day,up_minutes,down_minutes) VALUES ($1,$2,$3,$4)
        ON CONFLICT (component,day) DO UPDATE SET up_minutes = status_daily.up_minutes + EXCLUDED.up_minutes,
        down_minutes = status_daily.down_minutes + EXCLUDED.down_minutes`, [component, day, up, down]);
}

function minutesText(ms: number): string {
    const minutes = Math.max(1, Math.round(ms / MINUTE_MS));
    return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

export async function tickStatusMonitor(now = Date.now(), probe: (now: number) => Promise<Probes> = probeComponents): Promise<void> {
    const probes = await probe(now);
    const alerts: OpsEventInput[] = [];
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.statusMonitor]);
        const state = await client.query<{ component: string; last_checked: Date | null; down_since: Date | null; alerted: boolean }>(
            "SELECT component,last_checked,down_since,alerted FROM status_monitor");
        const previous = new Map(state.rows.map(row => [row.component, row]));
        const lastWebsite = previous.get("website")?.last_checked?.getTime();
        if (lastWebsite !== undefined) {
            const gap = Math.min(MAX_GAP_MINUTES, Math.floor((now - lastWebsite) / MINUTE_MS) - 1);
            if (gap > 0) {
                for (const part of splitMinutesByDay(lastWebsite + MINUTE_MS, gap)) await addMinutes(client, "website", part.day, 0, part.minutes);
            }
            if (gap >= 3) {
                alerts.push({ source: "watchdog", kind: "website_down", level: "error", title: "Website was down",
                    body: `The API was not running for about ${minutesText(gap * MINUTE_MS)} before ${new Date(now).toISOString()}.` });
            }
        }
        for (const component of statusComponents) {
            const up = probes[component.id];
            const before = previous.get(component.id);
            let downSince = before?.down_since?.getTime() ?? null;
            let alerted = before?.alerted ?? false;
            if (up !== null) {
                await addMinutes(client, component.id, utcDay(now), up ? 1 : 0, up ? 0 : 1);
                if (!up) {
                    downSince ??= now;
                    if (!alerted && now - downSince >= ALERT_AFTER_MS) {
                        alerts.push({ source: "watchdog", kind: `${component.id}_down`, level: "error", title: `${component.name} is down`,
                            body: `Down for ${minutesText(now - downSince)} so far.` });
                        alerted = true;
                    }
                } else {
                    if (alerted && downSince !== null) {
                        alerts.push({ source: "watchdog", kind: `${component.id}_recovered`, title: `${component.name} recovered`,
                            body: `It was down for about ${minutesText(now - downSince)}.` });
                    }
                    downSince = null;
                    alerted = false;
                }
            }
            await client.query(`INSERT INTO status_monitor (component,last_checked,down_since,alerted) VALUES ($1,$2,$3,$4)
                ON CONFLICT (component) DO UPDATE SET last_checked=EXCLUDED.last_checked,down_since=EXCLUDED.down_since,alerted=EXCLUDED.alerted`,
            [component.id, new Date(now), downSince === null ? null : new Date(downSince), alerted]);
        }
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
    } finally {
        client.release();
    }
    for (const alert of alerts) await recordOpsEvent(alert);
}

export function backupOverdue(lastOk: Date | null, firstEvent: Date | null, lastMissed: Date | null, now = Date.now()): boolean {
    const reference = lastOk ?? firstEvent;
    if (!reference || now - reference.getTime() <= BACKUP_OVERDUE_MS) return false;
    return !lastMissed || now - lastMissed.getTime() > 24 * 60 * MINUTE_MS;
}

export async function checkBackupWatchdog(now = Date.now()): Promise<void> {
    const result = await getPool().query<{ last_ok: Date | null; first_event: Date | null; last_missed: Date | null }>(`SELECT
        (SELECT max(created_at) FROM ops_events WHERE kind = 'backup_ok') AS last_ok,
        (SELECT min(created_at) FROM ops_events) AS first_event,
        (SELECT max(created_at) FROM ops_events WHERE kind = 'backup_missed') AS last_missed`);
    const row = result.rows[0];
    if (!backupOverdue(row.last_ok, row.first_event, row.last_missed, now)) return;
    await recordOpsEvent({ source: "watchdog", kind: "backup_missed", level: "error", title: "No backup in over 26 hours",
        body: `Last successful backup: ${row.last_ok ? row.last_ok.toISOString() : "none recorded"}. Check the cron job and backup.log.` });
}

export function statusDates(now: number, days = STATUS_DAYS): string[] {
    const today = new Date(now);
    return Array.from({ length: days }, (_, index) =>
        utcDay(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - (days - 1 - index))));
}

export function formatPercent(value: number): string {
    return `${(Math.floor(value * 100) / 100).toFixed(2).replace(/\.?0+$/, "")}%`;
}

export function classifyMinutes(date: string, up: number, down: number): StatusDay {
    const total = up + down;
    if (!total) return { date, state: "none", detail: "No data" };
    const uptime = formatPercent(up / total * 100);
    if (!down) return { date, state: "up", detail: `${uptime} uptime` };
    return { date, state: down <= 30 ? "minor" : "down", detail: `${uptime} uptime, ${down} min down` };
}

export function classifyBackupDay(date: string, ok: boolean, failed: boolean, today: string, trackingStart: string | null): StatusDay {
    if (ok && failed) return { date, state: "minor", detail: "Backup ok after a failed attempt" };
    if (failed) return { date, state: "down", detail: "Backup failed" };
    if (ok) return { date, state: "up", detail: "Backup ok" };
    if (trackingStart && date >= trackingStart && date < today) return { date, state: "down", detail: "No backup" };
    return { date, state: "none", detail: "No data" };
}

async function backupComponent(dates: string[], now: number): Promise<StatusComponentReport> {
    const pool = getPool();
    const [days, first, last] = await Promise.all([
        pool.query<{ day: string; ok: boolean; failed: boolean }>(`SELECT (created_at AT TIME ZONE 'UTC')::date::text AS day,
            bool_or(kind = 'backup_ok') AS ok, bool_or(kind IN ('backup_failed','upload_failed')) AS failed
            FROM ops_events WHERE source = 'backup' AND created_at >= $1::date GROUP BY 1`, [dates[0]]),
        pool.query<{ day: string | null }>("SELECT (min(created_at) AT TIME ZONE 'UTC')::date::text AS day FROM ops_events WHERE source = 'backup'"),
        pool.query<{ kind: string; created_at: Date }>(`SELECT kind,created_at FROM ops_events
            WHERE source = 'backup' AND kind <> 'backup_start' ORDER BY ops_events.id DESC LIMIT 1`),
    ]);
    const byDay = new Map(days.rows.map(row => [row.day, row]));
    const today = utcDay(now);
    const trackingStart = first.rows[0]?.day ?? null;
    const reports = dates.map(date => classifyBackupDay(date, byDay.get(date)?.ok ?? false, byDay.get(date)?.failed ?? false, today, trackingStart));
    const tracked = reports.filter(day => day.state !== "none");
    const latest = last.rows[0];
    return {
        id: "backups",
        name: "Backups",
        description: "Nightly database backup and encrypted off-site copy.",
        status: !latest ? "unknown"
            : (latest.kind === "backup_ok" || latest.kind === "upload_ok") && now - latest.created_at.getTime() <= BACKUP_OVERDUE_MS ? "operational" : "down",
        uptime: tracked.length ? Math.floor(tracked.filter(day => day.state === "up").length / tracked.length * 10_000) / 100 : null,
        days: reports,
    };
}

export async function statusReport(includeBackups: boolean, now = Date.now()): Promise<StatusReport> {
    const dates = statusDates(now);
    const [rows, probes] = await Promise.all([
        getPool().query<{ component: string; day: string; up_minutes: number; down_minutes: number }>(
            "SELECT component,day::text AS day,up_minutes,down_minutes FROM status_daily WHERE day >= $1::date", [dates[0]]),
        probeComponents(now),
    ]);
    const minutes = new Map(rows.rows.map(row => [`${row.component}|${row.day}`, row]));
    const components: StatusComponentReport[] = statusComponents.map(component => {
        let up = 0;
        let down = 0;
        const days = dates.map(date => {
            const row = minutes.get(`${component.id}|${date}`);
            up += row?.up_minutes ?? 0;
            down += row?.down_minutes ?? 0;
            return classifyMinutes(date, row?.up_minutes ?? 0, row?.down_minutes ?? 0);
        });
        const live = probes[component.id];
        return {
            ...component,
            status: live === null ? "unknown" : live ? "operational" : "down",
            uptime: up + down ? Math.floor(up / (up + down) * 10_000) / 100 : null,
            days,
        };
    });
    if (includeBackups) components.push(await backupComponent(dates, now));
    return { generatedAt: new Date(now).toISOString(), components };
}

let publicCache: { at: number; report: Promise<StatusReport> } | null = null;

export function publicStatusReport(now = Date.now()): Promise<StatusReport> {
    if (!publicCache || now - publicCache.at > 30_000) {
        const report = statusReport(false, now);
        publicCache = { at: now, report };
        report.catch(() => { if (publicCache?.report === report) publicCache = null; });
    }
    return publicCache.report;
}
