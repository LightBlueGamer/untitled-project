import { describe, expect, test, vi } from "vitest";
import { Client, Pool } from "pg";
import { browseTable, updateRow } from "../src/admin/adminDatabase.js";

const columns = [
    { name: "id", type: "text", primary: true, generated: false, nullable: false },
    { name: "data", type: "jsonb", primary: false, generated: false, nullable: false },
];
const table = { schema: "public", table: "players", columns: ["id", "data"] };

function database() {
    const pool = new Pool();
    const query = vi.spyOn(pool, "query");
    const result = { command: "", oid: 0, fields: [], rowCount: 0 };
    query.mockResolvedValueOnce({ ...result, rows: columns });
    const client = Object.assign(new Client(), { release: vi.fn() });
    const clientQuery = vi.spyOn(client, "query").mockResolvedValue({ ...result, rows: [] });
    vi.spyOn(pool, "connect").mockResolvedValue(client);
    return { pool, query, clientQuery, result };
}

describe("desktop database editor", () => {
    test("keeps values and search text as parameters, preserving large JSON numbers", async () => {
        const { pool, query, result } = database();
        const json = '{"balance": 9007199254740993}';
        query.mockResolvedValueOnce({ ...result, rows: [["player", json]], rowCount: 1 });
        const page = await browseTable(pool, { ...table, offset: 0, filter: "'; DROP TABLE players; --" });
        expect(page.rows).toEqual([["player", json]]);
        const call = query.mock.calls[1][0];
        expect(call).toMatchObject({ values: [51, 0, "'; DROP TABLE players; --"], rowMode: "array" });
        expect(call.text).not.toContain("DROP TABLE");
    });

    test("updates only the selected unchanged row with parameterized text", async () => {
        const { pool, clientQuery, result } = database();
        clientQuery.mockResolvedValueOnce({ ...result, rows: [] });
        clientQuery.mockResolvedValueOnce({ ...result, rows: [], rowCount: 1 });
        const original = ["player", '{"balance": 9007199254740993}'];
        const updated = ["player", '{"balance": 9007199254740994}'];
        await expect(updateRow(pool, { ...table, original, values: updated })).resolves.toEqual({ updated: true });
        const call = clientQuery.mock.calls[1][0];
        expect(call).toMatchObject({ values: [updated[1], ...original] });
        expect(call.text).toContain('"id"::text IS NOT DISTINCT FROM');
        expect(call.text).toContain('"data"::text IS NOT DISTINCT FROM');
        expect(call.text).not.toContain(updated[1]);
    });

    test("rejects stale rows and primary-key edits", async () => {
        const { pool, clientQuery, result } = database();
        clientQuery.mockResolvedValueOnce({ ...result, rows: [] });
        clientQuery.mockResolvedValueOnce({ ...result, rows: [], rowCount: 0 });
        await expect(updateRow(pool, { ...table, original: ["a", "{}"], values: ["a", '{"x":1}'] }))
            .rejects.toThrow("row changed");
        expect(clientQuery).toHaveBeenLastCalledWith("ROLLBACK");
        const second = database();
        await expect(updateRow(second.pool, { ...table, original: ["a", "{}"], values: ["b", "{}"] }))
            .rejects.toThrow("Primary");
        expect(second.query).toHaveBeenCalledOnce();
    });

    test("does not allow edits without a primary key", async () => {
        const pool = new Pool();
        vi.spyOn(pool, "query").mockResolvedValueOnce({
            command: "", oid: 0, fields: [], rowCount: 1,
            rows: [{ ...columns[1] }],
        });
        await expect(updateRow(pool, { ...table, original: ["{}"], values: ['{"x":1}'] }))
            .rejects.toThrow("without a primary key");
    });

    test("rejects edits after the table schema changes", async () => {
        const { pool, clientQuery } = database();
        await expect(updateRow(pool, { ...table, columns: ["id", "old_name"], original: ["a", "{}"], values: ["a", '{"x":1}'] }))
            .rejects.toThrow("schema changed");
        expect(clientQuery).not.toHaveBeenCalled();
    });
});
