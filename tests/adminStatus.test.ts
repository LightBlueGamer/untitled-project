import { describe, expect, test } from "vitest";
import { readBotHeartbeat, statusSnapshot } from "../src/admin/adminStatus.js";

describe("bot heartbeat", () => {
    const now = Date.parse("2026-12-03T19:00:00Z");
    const heartbeat = { updatedAt: new Date(now - 10_000).toISOString(), uptimeSeconds: 120, ready: true, guildCount: 2 };

    test("accepts a recent heartbeat and rejects offline or invalid samples", () => {
        expect(readBotHeartbeat(JSON.stringify(heartbeat), now)).toEqual(heartbeat);
        expect(() => readBotHeartbeat(null, now)).toThrow("unavailable");
        expect(() => readBotHeartbeat(JSON.stringify(heartbeat), now + 21_000)).toThrow("stale");
        expect(() => readBotHeartbeat(JSON.stringify({ ...heartbeat, uptimeSeconds: -1 }), now)).toThrow("Invalid");
        expect(() => readBotHeartbeat(JSON.stringify({ ...heartbeat, updatedAt: new Date(now + 6000).toISOString() }), now)).toThrow("stale");
    });

    test("preserves unavailable counts and rejects stale, mismatched and invalid member samples", () => {
        const bot = JSON.stringify(heartbeat);
        const members = { uniqueUsers: 42, guildCount: 2, updatedAt: new Date(now).toISOString() };
        expect(statusSnapshot(bot, JSON.stringify(members), now).members.value).toBe(42);
        expect(statusSnapshot(bot, JSON.stringify(members), now).bot.uptimeSeconds).toBe(130);
        expect(statusSnapshot(bot, null, now).members).toMatchObject({ value: null, error: expect.any(String) });
        expect(statusSnapshot(bot, JSON.stringify({ ...members, guildCount: 3 }), now).members.value).toBeNull();
        expect(statusSnapshot(bot, JSON.stringify({ ...members, updatedAt: new Date(now - 46 * 60 * 1000).toISOString() }), now).members.value).toBeNull();
        expect(() => statusSnapshot(bot, JSON.stringify({ ...members, uniqueUsers: -1 }), now)).toThrow("Invalid");
    });
});
