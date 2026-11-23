import type { Pool } from "pg";

interface Column {
    name: string;
    type: string;
    primary: boolean;
    generated: boolean;
    nullable: boolean;
}

interface TableRequest {
    schema?: unknown;
    table?: unknown;
}

type Cell = string | null;
const pageSize = 50;
const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;

async function columnsFor(pool: Pool, request: TableRequest): Promise<Column[]> {
    if (typeof request.schema !== "string" || typeof request.table !== "string") throw new Error("Invalid table");
    const result = await pool.query<Column>(`
        SELECT a.attname AS name, pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
               COALESCE(a.attnum = ANY(i.indkey), false) AS primary,
               (a.attgenerated <> '' OR a.attidentity <> '') AS generated,
               NOT a.attnotnull AS nullable
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
        LEFT JOIN pg_catalog.pg_index i ON i.indrelid = c.oid AND i.indisprimary
        WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'p')
          AND n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND n.nspname NOT LIKE 'pg\\_%'
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum
    `, [request.schema, request.table]);
    if (!result.rows.length) throw new Error("Table not found or has no columns");
    return result.rows;
}

function tableName(request: TableRequest): string {
    if (typeof request.schema !== "string" || typeof request.table !== "string") throw new Error("Invalid table");
    return `${quote(request.schema)}.${quote(request.table)}`;
}

function validateCells(value: unknown, length: number): asserts value is Cell[] {
    if (!Array.isArray(value) || value.length !== length ||
        value.some(cell => cell !== null && typeof cell !== "string")) {
        throw new Error("Invalid row values");
    }
}

export async function listTables(pool: Pool) {
    const result = await pool.query<{ schema: string; name: string }>(`
        SELECT n.nspname AS schema, c.relname AS name
        FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND n.nspname NOT LIKE 'pg\\_%'
        ORDER BY n.nspname, c.relname
    `);
    return result.rows;
}

export async function browseTable(pool: Pool, request: TableRequest & { offset?: unknown; filter?: unknown }) {
    if (!Number.isSafeInteger(request.offset) || typeof request.offset !== "number" || request.offset < 0) {
        throw new Error("Invalid page offset");
    }
    if (typeof request.filter !== "string") throw new Error("Invalid table filter");
    const columns = await columnsFor(pool, request);
    const keys = columns.filter(column => column.primary);
    const order = keys.length ? ` ORDER BY ${keys.map(column => quote(column.name)).join(", ")}` : "";
    const fields = columns.map(column => `${quote(column.name)}::text`).join(", ");
    const filter = request.filter ? ` WHERE strpos(lower(concat_ws(' ', ${fields})), lower($3)) > 0` : "";
    const result = await pool.query<Cell[]>({
        text: `SELECT ${fields} FROM ${tableName(request)}${filter}${order} LIMIT $1 OFFSET $2`,
        values: request.filter ? [pageSize + 1, request.offset, request.filter] : [pageSize + 1, request.offset],
        rowMode: "array",
    });
    return { columns, rows: result.rows.slice(0, pageSize), more: result.rows.length > pageSize };
}

export async function updateRow(
    pool: Pool,
    request: TableRequest & { original?: unknown; values?: unknown; columns?: unknown },
) {
    const columns = await columnsFor(pool, request);
    if (!columns.some(column => column.primary)) throw new Error("Tables without a primary key are read-only");
    if (!Array.isArray(request.columns) || request.columns.length !== columns.length ||
        request.columns.some((name, i) => name !== columns[i].name)) {
        throw new Error("The table schema changed. Reload the table before saving.");
    }
    validateCells(request.original, columns.length);
    validateCells(request.values, columns.length);
    const original = request.original;
    const values = request.values;
    const changed: number[] = [];
    for (let i = 0; i < columns.length; i++) {
        if (values[i] === original[i]) continue;
        if (columns[i].primary || columns[i].generated) throw new Error("Primary and generated columns cannot be edited");
        changed.push(i);
    }
    if (!changed.length) throw new Error("No changes to save");
    const parameters: Cell[] = [];
    const assignments = changed.map(i => {
        parameters.push(values[i]);
        return `${quote(columns[i].name)} = $${parameters.length}`;
    });
    const conditions = columns.map((column, i) => {
        parameters.push(original[i]);
        return `${quote(column.name)}::text IS NOT DISTINCT FROM $${parameters.length}`;
    });
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const result = await client.query({
            text: `UPDATE ${tableName(request)} SET ${assignments.join(", ")} WHERE ${conditions.join(" AND ")}`,
            values: parameters,
        });
        if (result.rowCount !== 1) throw new Error("The row changed or was removed. Reload it before saving.");
        await client.query("COMMIT");
        return { updated: true };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}
