export const botHeartbeatKey = "admin:bot-heartbeat";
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
