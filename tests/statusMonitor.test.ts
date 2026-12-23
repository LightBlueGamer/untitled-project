import { describe, expect, test } from "vitest";
import { backupOverdue, classifyBackupDay, classifyMinutes, formatPercent, splitMinutesByDay, statusDates } from "../src/core/statusMonitor.js";

const hour = 60 * 60_000;

describe("status monitor helpers", () => {
    test("splits a gap across UTC days", () => {
        expect(splitMinutesByDay(Date.UTC(2026, 11, 23, 23, 58), 5)).toEqual([
            { day: "2026-12-23", minutes: 2 },
            { day: "2026-12-24", minutes: 3 },
        ]);
        expect(splitMinutesByDay(Date.UTC(2026, 11, 23, 10), 0)).toEqual([]);
        expect(splitMinutesByDay(Date.UTC(2026, 11, 30, 12), 3 * 24 * 60).map(part => part.minutes)).toEqual([720, 1440, 1440, 720]);
    });

    test("lists the last 90 UTC days ending today", () => {
        const dates = statusDates(Date.UTC(2026, 11, 23, 22));
        expect(dates).toHaveLength(90);
        expect(dates.at(-1)).toBe("2026-12-23");
        expect(dates[0]).toBe("2026-09-25");
    });

    test("never rounds partial uptime up to 100%", () => {
        expect(formatPercent(100)).toBe("100%");
        expect(formatPercent(99.9999)).toBe("99.99%");
        expect(formatPercent(97.5)).toBe("97.5%");
    });

    test("classifies days by minutes down", () => {
        expect(classifyMinutes("d", 0, 0)).toEqual({ date: "d", state: "none", detail: "No data" });
        expect(classifyMinutes("d", 1440, 0)).toEqual({ date: "d", state: "up", detail: "100% uptime" });
        expect(classifyMinutes("d", 1430, 10).state).toBe("minor");
        expect(classifyMinutes("d", 1000, 440)).toEqual({ date: "d", state: "down", detail: "69.44% uptime, 440 min down" });
    });

    test("classifies backup days, counting missing past days only after tracking starts", () => {
        expect(classifyBackupDay("2026-12-20", true, false, "2026-12-23", "2026-12-01").state).toBe("up");
        expect(classifyBackupDay("2026-12-20", true, true, "2026-12-23", "2026-12-01").state).toBe("minor");
        expect(classifyBackupDay("2026-12-20", false, true, "2026-12-23", "2026-12-01").state).toBe("down");
        expect(classifyBackupDay("2026-12-20", false, false, "2026-12-23", "2026-12-01")).toMatchObject({ state: "down", detail: "No backup" });
        expect(classifyBackupDay("2026-12-23", false, false, "2026-12-23", "2026-12-01").state).toBe("none");
        expect(classifyBackupDay("2026-11-30", false, false, "2026-12-23", "2026-12-01").state).toBe("none");
        expect(classifyBackupDay("2026-12-20", false, false, "2026-12-23", null).state).toBe("none");
    });

    test("flags an overdue backup once a day", () => {
        const now = Date.UTC(2026, 11, 23, 12);
        expect(backupOverdue(null, null, null, now)).toBe(false);
        expect(backupOverdue(new Date(now - 25 * hour), null, null, now)).toBe(false);
        expect(backupOverdue(new Date(now - 27 * hour), null, null, now)).toBe(true);
        expect(backupOverdue(null, new Date(now - 27 * hour), null, now)).toBe(true);
        expect(backupOverdue(new Date(now - 30 * hour), null, new Date(now - 2 * hour), now)).toBe(false);
        expect(backupOverdue(new Date(now - 50 * hour), null, new Date(now - 25 * hour), now)).toBe(true);
    });
});
