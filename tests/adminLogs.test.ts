import { afterEach, describe, expect, test } from "vitest";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLogs } from "../src/admin/adminLogs.js";

const directories: string[] = [];
async function logDirectory(contents: string) {
    const directory = await mkdtemp(join(tmpdir(), "admin-logs-"));
    directories.push(directory);
    await writeFile(join(directory, "combined.log"), contents);
    return directory;
}
afterEach(async () => {
    for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

describe("persistent admin logs", () => {
    test("reads every matching line across pages with correct UTF-8 byte offsets", async () => {
        const lines = Array.from({ length: 650 }, (_, i) => `Entry ${i}: café`);
        const directory = await logDirectory(lines.join("\n") + "\n");
        let offset = 0;
        const received: string[] = [];
        for (;;) {
            const page = await readLogs(directory, { offset, filter: "CAFÉ" });
            received.push(...page.lines);
            offset = page.offset;
            if (!page.more) break;
        }
        expect(received).toEqual(lines);
        expect(offset).toBe(Buffer.byteLength(lines.join("\n") + "\n"));
    });

    test("retains a partial line until it is completed, including after skipped lines", async () => {
        const directory = await logDirectory("ignore\nMatch one\nmatch par");
        const first = await readLogs(directory, { offset: 0, filter: "match" });
        expect(first.lines).toEqual(["Match one"]);
        expect(first.more).toBe(false);
        await appendFile(join(directory, "combined.log"), "tial\n");
        const next = await readLogs(directory, { offset: first.offset, filter: "match" });
        expect(next.lines).toEqual(["match partial"]);
    });

    test("rejects invalid offsets and reports shortened files", async () => {
        const directory = await logDirectory("line\n");
        await expect(readLogs(directory, { offset: -1, filter: "" })).rejects.toThrow("Invalid offset");
        await expect(readLogs(directory, { offset: 100, filter: "" })).rejects.toThrow("shortened");
    });

    test("starts live viewing at the last 200 complete lines and retains a partial line", async () => {
        const lines = Array.from({ length: 250 }, (_, i) => `Entry ${i}: café ${"x".repeat(400)}`);
        const directory = await logDirectory(lines.join("\n") + "\npartial");
        const page = await readLogs(directory, { offset: 0, filter: "", tail: true });
        expect(page.lines).toEqual(lines.slice(-200));
        expect(page.tail).toBe(true);
        expect(page.offset).toBe(Buffer.byteLength(lines.join("\n") + "\n"));
        await appendFile(join(directory, "combined.log"), " done\nnew line\n");
        const next = await readLogs(directory, { offset: page.offset, filter: "" });
        expect(next.lines).toEqual(["partial done", "new line"]);
    });

    test("filters within the latest lines without scanning older matches", async () => {
        const directory = await logDirectory(["old match", ...Array(200).fill("other"), "partial"].join("\n"));
        const page = await readLogs(directory, { offset: 0, filter: "match", tail: true });
        expect(page.lines).toEqual([]);
        expect(page.offset).toBe(Buffer.byteLength(["old match", ...Array(200).fill("other"), ""].join("\n")));
        await expect(readLogs(directory, { offset: 0, filter: "", tail: "yes" as never })).rejects.toThrow("Invalid tail");
    });
});
