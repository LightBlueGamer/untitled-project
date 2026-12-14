import { getPool } from "../../core/database.js";
import { replaceCompanion, type Companion } from "../../resources/companions.js";
import { setStoredCompanionImage, type StoredCompanionImage } from "../../resources/companionImages.js";

interface CatalogRow {
    key: string;
    definition: Companion;
    updated_at: Date;
    default_image: Buffer | null;
    default_extension: string | null;
    male_image: Buffer | null;
    male_extension: string | null;
    pregnant_image: Buffer | null;
    pregnant_extension: string | null;
}

interface CatalogVersion {
    key: string;
    updated_at: Date;
}

let catalogVersions: Map<string, number> | undefined;
let refreshInFlight: Promise<void> | undefined;

function applyRow(row: CatalogRow): void {
    replaceCompanion(row.key, row.definition);
    setStoredCompanionImage(row.key, "default", row.default_image
        ? { data: row.default_image, extension: row.default_extension! } : null);
    setStoredCompanionImage(row.key, "male", row.male_image
        ? { data: row.male_image, extension: row.male_extension! } : null);
    setStoredCompanionImage(row.key, "pregnant", row.pregnant_image
        ? { data: row.pregnant_image, extension: row.pregnant_extension! } : null);
}

async function loadCatalogRows(keys?: string[]): Promise<CatalogRow[]> {
    const sql = `SELECT key, definition, updated_at, default_image, default_extension, male_image, male_extension,
                 pregnant_image, pregnant_extension
                 FROM companion_catalog${keys ? " WHERE key = ANY($1::text[])" : ""}`;
    const result = keys
        ? await getPool().query<CatalogRow>(sql, [keys])
        : await getPool().query<CatalogRow>(sql);
    return result.rows;
}

export function refreshCompanionCatalog(): Promise<void> {
    if (refreshInFlight) return refreshInFlight;
    refreshInFlight = (async () => {
        if (!catalogVersions) {
            const rows = await loadCatalogRows();
            rows.forEach(applyRow);
            catalogVersions = new Map(rows.map(row => [row.key, row.updated_at.getTime()]));
            return;
        }

        const result = await getPool().query<CatalogVersion>(
            "SELECT key, updated_at FROM companion_catalog",
        );
        const changedKeys = result.rows
            .filter(row => catalogVersions!.get(row.key) !== row.updated_at.getTime())
            .map(row => row.key);
        if (!changedKeys.length) return;

        const rows = await loadCatalogRows(changedKeys);
        rows.forEach(applyRow);
        for (const key of changedKeys) {
            const row = rows.find(candidate => candidate.key === key);
            if (row) catalogVersions.set(key, row.updated_at.getTime());
            else catalogVersions.delete(key);
        }
    })().finally(() => { refreshInFlight = undefined; });
    return refreshInFlight;
}

export async function getCompanionCatalogEditTimes(): Promise<ReadonlyMap<string, Date>> {
    const result = await getPool().query<{ key: string; updated_at: Date }>(
        "SELECT key, updated_at FROM companion_catalog",
    );
    return new Map(result.rows.map(row => [row.key, row.updated_at]));
}

export async function initializeCompanionCatalog(): Promise<void> {
    await getPool().query(`
        CREATE TABLE IF NOT EXISTS companion_catalog (
            key TEXT PRIMARY KEY,
            definition JSONB NOT NULL,
            default_image BYTEA,
            default_extension TEXT,
            male_image BYTEA,
            male_extension TEXT,
            pregnant_image BYTEA,
            pregnant_extension TEXT,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            CHECK ((default_image IS NULL) = (default_extension IS NULL)),
            CHECK ((male_image IS NULL) = (male_extension IS NULL)),
            CHECK ((pregnant_image IS NULL) = (pregnant_extension IS NULL))
        )`);
    await refreshCompanionCatalog();
    setInterval(() => {
        void refreshCompanionCatalog().catch(error => console.error("Failed to refresh companion catalog:", error));
    }, 10_000).unref();
}

export async function saveCompanionDefinition(
    key: string,
    definition: Companion,
    images: Partial<Record<"default" | "male" | "pregnant", StoredCompanionImage | null>>,
): Promise<Date> {
    const result = await getPool().query<CatalogRow>(`
        INSERT INTO companion_catalog (key, definition)
        VALUES ($1, $2::jsonb)
        ON CONFLICT (key) DO UPDATE
        SET definition = EXCLUDED.definition, updated_at = now()
        RETURNING key, definition, updated_at, default_image, default_extension, male_image, male_extension,
                  pregnant_image, pregnant_extension`, [key, JSON.stringify(definition)]);
    const row = result.rows[0];
    for (const appearance of ["default", "male", "pregnant"] as const) {
        if (!(appearance in images)) continue;
        const image = images[appearance];
        await getPool().query(
            `UPDATE companion_catalog
             SET ${appearance}_image = $2, ${appearance}_extension = $3, updated_at = now()
             WHERE key = $1`,
            [key, image?.data ?? null, image?.extension ?? null],
        );
        if (appearance === "default") {
            row.default_image = image?.data ?? null;
            row.default_extension = image?.extension ?? null;
        } else if (appearance === "male") {
            row.male_image = image?.data ?? null;
            row.male_extension = image?.extension ?? null;
        } else {
            row.pregnant_image = image?.data ?? null;
            row.pregnant_extension = image?.extension ?? null;
        }
    }
    const updated = await getPool().query<{ updated_at: Date }>(
        "SELECT updated_at FROM companion_catalog WHERE key = $1", [key],
    );
    row.updated_at = updated.rows[0].updated_at;
    applyRow(row);
    catalogVersions?.set(row.key, row.updated_at.getTime());
    return row.updated_at;
}
