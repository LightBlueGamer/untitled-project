import type { PoolClient } from "pg";
import { getPool } from "./database.js";
import { getCompanion } from "./resources/companions.js";

export const teamCapacity = 5;

export function describeCompanionTeam(members: readonly string[]) {
    return members.map((key, index) => {
        const companion = getCompanion(key);
        return {
            slot: index + 1, key, name: companion?.name ?? null, rarity: companion?.rarity ?? null,
            stats: companion?.stats ?? null,
        };
    });
}

export async function getCompanionTeam(playerId: string, client: Pick<PoolClient, "query"> = getPool()): Promise<string[]> {
    const result = await client.query<{ members: string[] }>(
        "SELECT members FROM player_companion_teams WHERE player_id = $1", [playerId],
    );
    return result.rows[0]?.members ?? [];
}

export async function canRemoveCompanionCopies(client: PoolClient, playerId: string, key: string, remaining: number): Promise<boolean> {
    const members = await getCompanionTeam(playerId, client);
    return members.filter(member => member === key).length <= remaining;
}

export type TeamChangeResult = "added" | "removed" | "full" | "unowned" | "stale" | "missing" | "invalid";

export async function changeCompanionTeam(
    playerId: string,
    change: { action: "add"; key: string } | { action: "remove"; slot: number; expectedKey?: string },
): Promise<TeamChangeResult> {
    if (change.action === "add" && (!change.key || change.key.length > 100)) return "invalid";
    if (change.action === "remove" && (!Number.isInteger(change.slot) || change.slot < 1 || change.slot > teamCapacity)) return "invalid";
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const player = await client.query("SELECT id FROM players WHERE id = $1 FOR UPDATE", [playerId]);
        if (!player.rowCount) {
            await client.query("ROLLBACK");
            return "missing";
        }
        const members = await getCompanionTeam(playerId, client);
        let result: TeamChangeResult;
        if (change.action === "add") {
            const owned = await client.query<{ quantity: number }>(
                "SELECT quantity FROM player_companions WHERE player_id = $1 AND companion_key = $2", [playerId, change.key],
            );
            if (members.length >= teamCapacity) result = "full";
            else if ((owned.rows[0]?.quantity ?? 0) <= members.filter(key => key === change.key).length) result = "unowned";
            else {
                members.push(change.key);
                result = "added";
            }
        } else if (!members[change.slot - 1] || (change.expectedKey !== undefined && members[change.slot - 1] !== change.expectedKey)) {
            result = "stale";
        } else {
            members.splice(change.slot - 1, 1);
            result = "removed";
        }
        if (result === "added" || result === "removed") {
            await client.query(
                `INSERT INTO player_companion_teams (player_id, members) VALUES ($1, $2)
                 ON CONFLICT (player_id) DO UPDATE SET members = EXCLUDED.members`, [playerId, members],
            );
        }
        await client.query("COMMIT");
        return result;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}
