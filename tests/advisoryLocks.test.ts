import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { ADVISORY_LOCKS } from "../src/core/advisoryLocks.js";

function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap(name => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? sourceFiles(path) : path.endsWith(".ts") ? [path] : [];
    });
}

describe("advisory locks", () => {
    test("every lock key is unique", () => {
        const values = Object.values(ADVISORY_LOCKS);
        expect(new Set(values).size).toBe(values.length);
    });

    test("every key is a 32-bit-safe positive integer", () => {
        for (const [name, value] of Object.entries(ADVISORY_LOCKS)) {
            expect(Number.isSafeInteger(value) && value > 0 && value <= 2 ** 31 - 1, name).toBe(true);
        }
    });

    test("source code takes advisory locks only through the registry", () => {
        const literal = /pg_(?:try_)?advisory(?:_xact)?_(?:un)?lock(?:_shared)?\(\s*\d/;
        const offenders = sourceFiles("src").filter(path => literal.test(readFileSync(path, "utf8")));
        expect(offenders).toEqual([]);
    });
});
