export const botHeartbeatKey = "admin:bot-heartbeat";
export const adminStatusChannel = "admin:status-changed";
export const botHeartbeatMaxAgeMs = 30_000;

export function readBotHeartbeat(source: string | null, now = Date.now()) {
    if (!source) throw new Error("Bot heartbeat unavailable. Update and restart the bot.");
    const heartbeat = JSON.parse(source) as { updatedAt: string; uptimeSeconds: number; ready: boolean; guildCount: number };
    const updatedAt = Date.parse(heartbeat.updatedAt);
    if (!Number.isFinite(updatedAt) || !Number.isFinite(heartbeat.uptimeSeconds) || heartbeat.uptimeSeconds < 0 ||
        !Number.isInteger(heartbeat.guildCount) || heartbeat.guildCount < 0 || typeof heartbeat.ready !== "boolean") {
        throw new Error("Invalid bot heartbeat");
    }

    if (now - updatedAt > botHeartbeatMaxAgeMs || updatedAt > now + 5000) throw new Error("Bot heartbeat is stale; the bot may be offline.");
    return heartbeat;
}

export function statusSnapshot(heartbeat: string | null, source: string | null, now = Date.now()) {
    const bot = readBotHeartbeat(heartbeat, now);
    let members: { value: number | null; error: string | null; updatedAt: string | null } = {
        value: null, error: "Human member counts are not available yet.", updatedAt: null,
    };
    if (source) {
        const stats = JSON.parse(source) as { uniqueUsers: number; guildCount: number; updatedAt: string };
        const age = now - Date.parse(stats.updatedAt);
        if (!Number.isInteger(stats.uniqueUsers) || stats.uniqueUsers < 0 || !Number.isFinite(age)) {
            throw new Error("Invalid human member statistics");
        }
        members = age > 45 * 60 * 1000 || age < -5000 || stats.guildCount !== bot.guildCount
            ? { value: null, error: "Human member counts are stale or still updating.", updatedAt: stats.updatedAt }
            : { value: stats.uniqueUsers, error: null, updatedAt: stats.updatedAt };
    }
    return {
        bot: { ...bot, uptimeSeconds: bot.uptimeSeconds + Math.max(0, now - Date.parse(bot.updatedAt)) / 1000 },
        members, sampledAt: new Date(now).toISOString(),
    };
}
