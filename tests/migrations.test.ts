import { readdirSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { validateMigrations, type Migration } from "../src/core/migrations.js";
import { migrations } from "../src/migrations/index.js";

describe("migration registry", () => {
    test("registered migrations are valid and numbered without gaps", () => {
        expect(() => validateMigrations(migrations)).not.toThrow();
    });

    test("every migration file is registered under its file name", () => {
        const files = readdirSync("src/migrations").filter(name => name !== "index.ts").sort();
        const expected = migrations.map(migration => `${String(migration.version).padStart(4, "0")}_${migration.name}.ts`);
        expect(files).toEqual(expected);
    });

    test("rejects gaps, bad names and empty migrations", () => {
        const valid: Migration = { version: 1, name: "first_change", sql: "SELECT 1" };
        expect(() => validateMigrations([valid, { ...valid, version: 3 }])).toThrow("expected 2");
        expect(() => validateMigrations([{ ...valid, name: "Bad-Name" }])).toThrow("invalid name");
        expect(() => validateMigrations([{ ...valid, sql: "  " }])).toThrow("no SQL");
    });
});
