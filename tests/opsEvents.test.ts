import { describe, expect, test } from "vitest";
import { describeError, opsPushPayload, shouldRecordOpsEvent } from "../src/core/opsEvents.js";

describe("ops events", () => {
    test("records info events every time", () => {
        const event = { source: "unit", kind: "vote", title: "info repeat" };
        expect(shouldRecordOpsEvent(event, 1_000)).toBe(true);
        expect(shouldRecordOpsEvent(event, 1_001)).toBe(true);
    });

    test("records a repeated error at most once per ten minutes", () => {
        const event = { source: "unit", kind: "api_error", level: "error" as const, title: "error repeat" };
        expect(shouldRecordOpsEvent(event, 0)).toBe(true);
        expect(shouldRecordOpsEvent(event, 9 * 60_000)).toBe(false);
        expect(shouldRecordOpsEvent({ ...event, title: "other error" }, 9 * 60_000)).toBe(true);
        expect(shouldRecordOpsEvent(event, 10 * 60_000)).toBe(true);
    });

    test("builds a short push payload from the first body line", () => {
        expect(opsPushPayload({ id: "7", level: "error", title: "Backup failed", body: "line one\nline two" }))
            .toEqual({ title: "Error: Backup failed", body: "line one", tag: "ops-7", url: "/ops" });
        const long = opsPushPayload({ id: "8", level: "info", title: "Vote", body: "x".repeat(300) });
        expect(long.title).toBe("Vote");
        expect(long.body).toHaveLength(180);
        expect(long.body.endsWith("...")).toBe(true);
    });

    test("describes errors with their stack", () => {
        expect(describeError(new Error("boom"))).toContain("Error: boom");
        expect(describeError("plain")).toBe("plain");
    });
});
