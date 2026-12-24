import { getPool } from "../core/database.js";

export const anonymousName = "Anonymous";

export async function anonymousNames(ids: readonly string[]): Promise<Map<string, string>> {
    try {
        const result = await getPool().query<{ id: string; name: string | null }>(
            "SELECT id, data->>'name' AS name FROM players WHERE id = ANY($1::text[]) AND data->'anonymous' = 'true'::jsonb",
            [ids],
        );
        return new Map(result.rows.map(row => [row.id, row.name || anonymousName]));
    } catch (error) {
        console.error("Could not check which players are anonymous; hiding their identities:", error);
        return new Map(ids.map(id => [id, anonymousName]));
    }
}
