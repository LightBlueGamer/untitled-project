import type { OpsEventInput } from "./opsEvents.js";

export interface ClientErrorReport {
    page: string;
    message: string;
    script: string;
    line: number;
    column: number;
    stack: string;
}

export const REPEAT_ALERT_MS = 6 * 60 * 60_000;
export const ALERT_WINDOW_MS = 60 * 60_000;
export const MAX_ALERTS_PER_WINDOW = 5;

function isText(value: unknown, maxLength: number): value is string {
    return typeof value === "string" && value.length <= maxLength && !value.includes("\0");
}

function isPosition(value: unknown): value is number {
    return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10_000_000;
}

export function parseClientError(body: unknown): ClientErrorReport | null {
    if (typeof body !== "object" || body === null) return null;
    const { page, message, script, line, column, stack } = body as Record<string, unknown>;
    if (!isText(page, 200) || !/^\/[\w./%-]*$/.test(page)) return null;
    if (!isText(message, 500) || !message.trim()) return null;
    if (!isText(script, 80) || !/^[\w-]+\.js$/.test(script)) return null;
    if (!isPosition(line) || !isPosition(column) || !isText(stack, 2000)) return null;
    return { page, message: message.replace(/\s+/g, " ").trim(), script, line, column, stack };
}

export function createClientErrorAlerts() {
    const groups = new Map<string, { alertedAt: number; repeats: number }>();
    let alerts: number[] = [];

    return (report: ClientErrorReport, now = Date.now()): OpsEventInput | null => {
        const location = `${report.script}:${report.line}`;
        const known = groups.get(location);
        if (known && now - known.alertedAt < REPEAT_ALERT_MS) {
            known.repeats += 1;
            return null;
        }
        alerts = alerts.filter(time => now - time < ALERT_WINDOW_MS);
        if (alerts.length >= MAX_ALERTS_PER_WINDOW) return null;
        for (const [key, group] of groups) if (now - group.alertedAt >= REPEAT_ALERT_MS) groups.delete(key);
        alerts.push(now);
        groups.set(location, { alertedAt: now, repeats: 0 });

        const loadFailure = `${report.script} failed to load`;
        const failedToLoad = report.line === 0 && report.message === loadFailure;
        const lines = [report.message, failedToLoad ? `On ${report.page}` : `At ${location}:${report.column} on ${report.page}`];
        if (known?.repeats) lines.push(`Reported ${known.repeats} more times since the last alert.`);
        if (alerts.length === MAX_ALERTS_PER_WINDOW) lines.push("Alert limit reached: other new page errors are held back for up to an hour.");
        if (report.stack) lines.push("", report.stack);
        return {
            source: "web",
            kind: "page_error",
            level: "error",
            title: `${failedToLoad ? loadFailure : `${location} crashed`} on ${report.page.replace(/\/[^/]*\d[^/]*/g, "/:id")}`,
            body: lines.join("\n"),
        };
    };
}
