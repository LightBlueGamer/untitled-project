import { describe, expect, test } from "vitest";
import { readBotHeartbeat } from "../src/admin/adminStatus.js";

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
});
