import type { PoolClient } from "pg";
import { getPool } from "../../core/database.js";
import { companionPotentialStats, getCompanion } from "../../resources/companions.js";
import { companionInstanceFromRow, type CompanionInstance, type InstanceRow } from "./companionInstances.js";

export const teamCapacity = 5;

export function describeCompanionTeam(members: readonly (string | CompanionInstance)[]) {
    return members.map((member, index) => {
        const key = typeof member === "string" ? member : member.key;
        const companion = getCompanion(key);
        return {
            slot: index + 1, key, name: (typeof member === "string" ? null : member.nickname) ?? companion?.name ?? null, rarity: companion?.rarity ?? null,
            stats: companion ? typeof member === "string" ? companion.stats : companionPotentialStats(companion.stats, member.potential) : null,
            ...(typeof member === "string" ? {} : { instanceId: member.id, gender: member.gender }),
        };
    });
}

export async function getIndividualCompanionTeam(playerId: string, client: Pick<PoolClient, "query"> = getPool()): Promise<CompanionInstance[]> {
    const result = await client.query<{ members: string[]; instances: InstanceRow[] }>(
        `SELECT p.members, COALESCE((SELECT jsonb_agg(row_to_json(copy)) FROM (
            SELECT i.id::text, i.companion_key AS key, i.gender, i.hp, i.dmg, i.def, i.spd, i.crit, i.nickname
            FROM companion_team_instances t JOIN companion_instances i ON i.id=t.instance_id
            WHERE t.player_id=p.player_id AND i.player_id=p.player_id ORDER BY t.slot
         ) copy), '[]'::jsonb) AS instances FROM player_companion_teams p WHERE p.player_id=$1`, [playerId],
    );
    if (!result.rows[0]) return [];
    const { members, instances } = result.rows[0];
    if (instances.length !== members.length || instances.some((row, index) => row.key !== members[index])) {
        throw new Error(`Companion team records are inconsistent for ${playerId}`);
    }
    return instances.map(companionInstanceFromRow);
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
    change: { action: "add"; key: string; instanceId?: string } | { action: "remove"; slot: number; expectedKey?: string },
): Promise<TeamChangeResult> {
    if (change.action === "add" && (!change.key || change.key.length > 100)) return "invalid";
    if (change.action === "add" && change.instanceId !== undefined && !/^[1-9]\d*$/.test(change.instanceId)) return "invalid";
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
        const instances = await client.query<{ id: string; key: string }>(
            `SELECT i.id::text, i.companion_key AS key FROM companion_team_instances t
             JOIN companion_instances i ON i.id=t.instance_id
             WHERE t.player_id=$1 AND i.player_id=$1 ORDER BY t.slot`, [playerId],
        );
        if (instances.rows.length !== members.length || instances.rows.some((row, index) => row.key !== members[index])) {
            throw new Error(`Companion team records are inconsistent for ${playerId}`);
        }
        const instanceIds = instances.rows.map(row => row.id);
        let result: TeamChangeResult;
        if (change.action === "add") {
            const owned = await client.query<{ id: string }>(
                `SELECT i.id::text FROM companion_instances i
                 WHERE i.player_id=$1 AND i.companion_key=$2
                   AND ($3::text IS NULL OR i.id::text=$3)
                   AND NOT EXISTS (SELECT 1 FROM companion_team_instances t WHERE t.instance_id=i.id)
                 ORDER BY i.id LIMIT 1 FOR UPDATE OF i`, [playerId, change.key, change.instanceId ?? null],
            );
            if (members.length >= teamCapacity) result = "full";
            else if (!owned.rows[0]) result = "unowned";
            else {
                members.push(change.key);
                instanceIds.push(owned.rows[0].id);
                result = "added";
            }
        } else if (!members[change.slot - 1] || (change.expectedKey !== undefined && members[change.slot - 1] !== change.expectedKey)) {
            result = "stale";
        } else {
            members.splice(change.slot - 1, 1);
            instanceIds.splice(change.slot - 1, 1);
            result = "removed";
        }
        if (result === "added" || result === "removed") {
            await client.query(
                `INSERT INTO player_companion_teams (player_id, members) VALUES ($1, $2)
                 ON CONFLICT (player_id) DO UPDATE SET members = EXCLUDED.members`, [playerId, members],
            );
            await client.query("DELETE FROM companion_team_instances WHERE player_id=$1", [playerId]);
            for (const [index, id] of instanceIds.entries()) {
                await client.query(
                    "INSERT INTO companion_team_instances (player_id,slot,instance_id) VALUES ($1,$2,$3)",
                    [playerId, index + 1, id],
                );
            }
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
