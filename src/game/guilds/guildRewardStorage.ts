import type { PoolClient } from "pg";
import { getPool } from "../../core/database.js";
import type { GuildLevelPlayer } from "./guildLevelStorage.js";
import { defaultLevelFormula, defaultMessageFormula } from "./guildFormula.js";

export interface GuildReward {
    id: string;
    guildId: string;
    prestige: number | null;
    level: number | null;
    roleId: string;
    pending: number;
    lastError: string | null;
}

interface RewardRow {
    id: string;
    guild_id: string;
    prestige: number | null;
    level: number | null;
    role_id: string;
    pending: number;
    last_error: string | null;
}

export class GuildRewardPermissionError extends Error {}

function rewardFromRow(row: RewardRow): GuildReward {
    return { id: row.id, guildId: row.guild_id, prestige: row.prestige, level: row.level, roleId: row.role_id, pending: row.pending, lastError: row.last_error };
}

export function crossedReward(reward: Pick<GuildReward, "prestige" | "level">, before: GuildLevelPlayer, after: GuildLevelPlayer, isNew = false): boolean {
    if (after.prestige < before.prestige || (after.prestige === before.prestige && after.level < before.level)) return false;
    if (reward.level === null) {
        return reward.prestige !== null &&
            (isNew && reward.prestige === before.prestige || reward.prestige > before.prestige && reward.prestige <= after.prestige);
    }
    const startPrestige = reward.prestige ?? before.prestige;
    const endPrestige = reward.prestige ?? after.prestige;
    for (let prestige = Math.max(startPrestige, before.prestige); prestige <= Math.min(endPrestige, after.prestige); prestige++) {
        const start = prestige === before.prestige ? before.level + (isNew ? 0 : 1) : 1;
        const end = prestige === after.prestige ? after.level : 10 * 2 ** prestige;
        if (reward.level >= start && reward.level <= end) return true;
    }
    return false;
}

export async function listGuildRewards(guildId: string): Promise<GuildReward[]> {
    const result = await getPool().query<RewardRow>(`
        SELECT r.*, count(q.user_id)::int AS pending, max(q.last_error) AS last_error
        FROM guild_level_rewards r LEFT JOIN guild_level_role_queue q ON q.reward_id = r.id
        WHERE r.guild_id = $1 GROUP BY r.id ORDER BY r.id
    `, [guildId]);
    return result.rows.map(rewardFromRow);
}

export async function addGuildReward(guildId: string, prestige: number | null, level: number | null, roleId: string): Promise<void> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await client.query(`
            INSERT INTO guild_level_settings (guild_id, level_formula, message_formula)
            VALUES ($1, $2, $3) ON CONFLICT DO NOTHING
        `, [guildId, defaultLevelFormula, defaultMessageFormula]);
        await client.query("SELECT guild_id FROM guild_level_settings WHERE guild_id = $1 FOR UPDATE", [guildId]);
        const result = await client.query<{ id: string }>(
            "INSERT INTO guild_level_rewards (guild_id, prestige, level, role_id) VALUES ($1, $2, $3, $4) RETURNING id",
            [guildId, prestige, level, roleId],
        );
        await client.query(`
            INSERT INTO guild_level_role_queue (reward_id, user_id)
            SELECT $2, user_id FROM guild_level_players
            WHERE guild_id = $1 AND ($3::integer IS NULL OR prestige = $3)
                AND ($4::integer IS NULL OR level = $4)
            ON CONFLICT DO NOTHING
        `, [guildId, result.rows[0].id, prestige, level]);
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}

export async function removeGuildReward(guildId: string, id: string): Promise<boolean> {
    const result = await getPool().query("DELETE FROM guild_level_rewards WHERE guild_id = $1 AND id = $2", [guildId, id]);
    return result.rowCount === 1;
}

export async function enqueueCrossedRewards(client: PoolClient, guildId: string, before: GuildLevelPlayer, after: GuildLevelPlayer, isNew = false, allowedRoles?: ReadonlySet<string>): Promise<void> {
    const result = await client.query<RewardRow>("SELECT * FROM guild_level_rewards WHERE guild_id = $1", [guildId]);
    for (const row of result.rows) {
        if (crossedReward({ prestige: row.prestige, level: row.level }, before, after, isNew)) {
            if (allowedRoles && !allowedRoles.has(row.role_id)) throw new GuildRewardPermissionError("A reached reward role is outside your or the bot's role hierarchy.");
            await client.query("INSERT INTO guild_level_role_queue (reward_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [row.id, after.userId]);
        }
    }
}
