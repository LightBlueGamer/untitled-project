import { getCache, getPool } from "../core/database.js";
import { anonymousNames } from "./anonymousPlayers.js";

export type DebugTopic = "chance" | "rewards" | "gambling" | "lootboxes" | "reward_dm";
export const debugTopics: readonly DebugTopic[] = ["chance", "rewards", "gambling", "lootboxes", "reward_dm"];
const logKey = "developer:debug-logs";
const maxLogs = 500;

export interface DebugContext {
    userId?: string;
    username?: string;
    guild?: string;
    channel?: string;
}

export async function setDebugSetting(topic: DebugTopic, enabled: boolean): Promise<void> {
    if (enabled) {
        await getPool().query(
            "INSERT INTO debug_settings (topic, scope) VALUES ($1, $2) ON CONFLICT DO NOTHING",
            [topic, "global"],
        );
    } else {
        await getPool().query("DELETE FROM debug_settings WHERE topic = $1 AND scope = $2", [topic, "global"]);
    }
}

export async function isDebugEnabled(topic: DebugTopic): Promise<boolean> {
    const result = await getPool().query(
        "SELECT 1 FROM debug_settings WHERE topic = $1 AND scope = $2",
        [topic, "global"],
    );
    return (result.rowCount ?? 0) > 0;
}

export async function isCasinoViewEnabled(): Promise<boolean> {
    const result = await getPool().query(
        "SELECT 1 FROM debug_settings WHERE topic = $1 AND scope = $2",
        ["casino_view_disabled", "global"],
    );
    return (result.rowCount ?? 0) === 0;
}

export async function setCasinoViewEnabled(enabled: boolean): Promise<void> {
    if (enabled) {
        await getPool().query("DELETE FROM debug_settings WHERE topic = $1 AND scope = $2", ["casino_view_disabled", "global"]);
    } else {
        await getPool().query(
            "INSERT INTO debug_settings (topic, scope) VALUES ($1, $2) ON CONFLICT DO NOTHING",
            ["casino_view_disabled", "global"],
        );
    }
}

export async function getDebugLogs(): Promise<unknown[]> {
    const entries = await getCache().lRange(logKey, 0, maxLogs - 1);
    return entries.map(entry => JSON.parse(entry) as unknown);
}

export async function forgetDebugLogs(userId: string): Promise<void> {
    const cache = getCache();
    for (const entry of await cache.lRange(logKey, 0, -1)) {
        if (entry.includes(userId)) await cache.lRem(logKey, 0, entry);
    }
}

export function debugLog(topic: DebugTopic, _scope: string, message: string, context: DebugContext = {}): void {
    void (async () => {
        if (!await isDebugEnabled(topic)) return;
        const entry = { timestamp: new Date().toISOString(), topic, message, ...context };
        if (entry.userId && entry.username && (await anonymousNames([entry.userId])).has(entry.userId)) delete entry.username;
        console.log(`[debug:${topic}] ${JSON.stringify(entry)}`);
        await getCache().multi().lPush(logKey, JSON.stringify(entry)).lTrim(logKey, 0, maxLogs - 1).exec();
    })().catch(error => console.error("Failed to record debug log:", topic, error));
}
