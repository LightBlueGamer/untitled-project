import { getPool } from "../../core/database.js";
import { defaultLevelFormula, defaultMessageFormula, evaluateGuildFormula, legacyDefaultLevelFormula } from "./guildFormula.js";
import { enqueueCrossedRewards } from "./guildRewardStorage.js";

export interface GuildLevelSettings {
    enabled: boolean;
    channelId: string | null;
    levelFormula: string;
    messageFormula: string;
}

export interface GuildLevelPlayer {
    userId: string;
    level: number;
    prestige: number;
    experience: number;
}

export class InvalidGuildProgressError extends Error {}

interface SettingsRow {
    enabled: boolean;
    channel_id: string | null;
    level_formula: string;
    message_formula: string;
}

interface PlayerRow {
    user_id: string;
    level: number;
    prestige: number;
    experience: string;
}

const defaults: GuildLevelSettings = {
    enabled: false, channelId: null, levelFormula: defaultLevelFormula, messageFormula: defaultMessageFormula,
};

function settingsFromRow(row?: SettingsRow): GuildLevelSettings {
    return row ? {
        enabled: row.enabled,
        channelId: row.channel_id,
        levelFormula: row.level_formula === legacyDefaultLevelFormula ? defaultLevelFormula : row.level_formula,
        messageFormula: row.message_formula,
    } : { ...defaults };
}

function playerFromRow(row: PlayerRow): GuildLevelPlayer {
    const experience = Number(row.experience);
    if (!Number.isSafeInteger(experience) || experience < 0) throw new Error("Invalid stored guild XP.");
    return { userId: row.user_id, level: row.level, prestige: row.prestige, experience };
}

export async function getGuildLevelSettings(guildId: string): Promise<GuildLevelSettings> {
    const result = await getPool().query<SettingsRow>("SELECT * FROM guild_level_settings WHERE guild_id = $1", [guildId]);
    return settingsFromRow(result.rows[0]);
}

export async function saveGuildLevelSettings(guildId: string, settings: GuildLevelSettings): Promise<void> {
    await getPool().query(`
        INSERT INTO guild_level_settings (guild_id, enabled, channel_id, level_formula, message_formula)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (guild_id) DO UPDATE SET enabled = EXCLUDED.enabled, channel_id = EXCLUDED.channel_id,
            level_formula = EXCLUDED.level_formula, message_formula = EXCLUDED.message_formula
    `, [guildId, settings.enabled, settings.channelId, settings.levelFormula, settings.messageFormula]);
}

export async function getGuildLevelPlayer(guildId: string, userId: string): Promise<GuildLevelPlayer | null> {
    const result = await getPool().query<PlayerRow>(
        "SELECT user_id, level, prestige, experience FROM guild_level_players WHERE guild_id = $1 AND user_id = $2",
        [guildId, userId],
    );
    return result.rows[0] ? playerFromRow(result.rows[0]) : null;
}

export async function getGuildLevelLeaderboard(guildId: string): Promise<GuildLevelPlayer[]> {
    const result = await getPool().query<PlayerRow>(`
        SELECT user_id, level, prestige, experience FROM guild_level_players WHERE guild_id = $1
        ORDER BY prestige DESC, level DESC, experience DESC, user_id ASC LIMIT 10
    `, [guildId]);
    return result.rows.map(playerFromRow);
}

export function advanceGuildLevel(player: GuildLevelPlayer, settings: GuildLevelSettings, baseXp: number) {
    const next = { ...player };
    const variables = () => ({ level: next.level, prestige: next.prestige, baseXp });
    const awarded = evaluateGuildFormula(settings.messageFormula, variables(), "message");
    next.experience += awarded;
    if (!Number.isSafeInteger(next.experience)) throw new Error("Guild XP exceeds the supported range.");
    let levelsGained = 0;
    let prestiged = false;
    for (;;) {
        const required = evaluateGuildFormula(settings.levelFormula, variables(), "level");
        if (next.experience < required) break;
        if (++levelsGained > 10_000) throw new Error("Guild XP award would cause too many level-ups.");
        next.experience -= required;
        next.level++;
        if (next.level >= 10 * 2 ** next.prestige) {
            next.prestige++;
            next.level = 1;
            next.experience = 0;
            prestiged = true;
            break;
        }
    }
    return { player: next, awarded, levelsGained, prestiged };
}

export async function awardGuildMessageXp(guildId: string, userId: string, baseXp: number) {
    if (!(await getGuildLevelSettings(guildId)).enabled) return null;
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const settingsResult = await client.query<SettingsRow>(
            "SELECT * FROM guild_level_settings WHERE guild_id = $1 FOR SHARE", [guildId],
        );
        const settings = settingsFromRow(settingsResult.rows[0]);
        if (!settings.enabled) {
            await client.query("COMMIT");
            return null;
        }
        const inserted = await client.query("INSERT INTO guild_level_players (guild_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [guildId, userId]);
        const result = await client.query<PlayerRow & { eligible: boolean }>(`
            SELECT user_id, level, prestige, experience,
                (last_awarded_at IS NULL OR last_awarded_at <= now() - interval '30 seconds') AS eligible
            FROM guild_level_players WHERE guild_id = $1 AND user_id = $2 FOR UPDATE
        `, [guildId, userId]);
        const row = result.rows[0];
        if (!row) throw new Error("Could not load guild player.");
        if (!row.eligible) {
            await client.query("COMMIT");
            return null;
        }
        const previous = playerFromRow(row);
        const progression = advanceGuildLevel(previous, settings, baseXp);
        await client.query(`
            UPDATE guild_level_players SET level = $3, prestige = $4, experience = $5, last_awarded_at = now()
            WHERE guild_id = $1 AND user_id = $2
        `, [guildId, userId, progression.player.level, progression.player.prestige, progression.player.experience]);
        await enqueueCrossedRewards(client, guildId, previous, progression.player, inserted.rowCount === 1);
        await client.query("COMMIT");
        return { ...progression, settings };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function listGuildLevelPlayers(guildId: string, offset: number): Promise<{ players: (GuildLevelPlayer & { name: string })[]; hasMore: boolean }> {
    const result = await getPool().query<PlayerRow & { name: string }>(`
        SELECT g.user_id, g.level, g.prestige, g.experience, COALESCE(NULLIF(p.data->>'name', ''), g.user_id) AS name
        FROM guild_level_players g LEFT JOIN players p ON p.id = g.user_id
        WHERE g.guild_id = $1 ORDER BY g.prestige DESC, g.level DESC, g.experience DESC, g.user_id ASC
        LIMIT 21 OFFSET $2
    `, [guildId, offset]);
    return { players: result.rows.slice(0, 20).map(row => ({ ...playerFromRow(row), name: row.name })), hasMore: result.rows.length > 20 };
}

export async function editGuildLevelPlayer(guildId: string, before: GuildLevelPlayer, after: GuildLevelPlayer, allowedRoles: ReadonlySet<string>): Promise<boolean> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await client.query(`
            INSERT INTO guild_level_settings (guild_id, level_formula, message_formula)
            VALUES ($1, $2, $3) ON CONFLICT DO NOTHING
        `, [guildId, defaultLevelFormula, defaultMessageFormula]);
        const settingsResult = await client.query<SettingsRow>("SELECT * FROM guild_level_settings WHERE guild_id = $1 FOR SHARE", [guildId]);
        const settings = settingsFromRow(settingsResult.rows[0]);
        const required = evaluateGuildFormula(settings.levelFormula, { level: after.level, prestige: after.prestige, baseXp: 0 }, "level");
        if (after.level >= 10 * 2 ** after.prestige || after.experience >= required) {
            throw new InvalidGuildProgressError("Level must be below the prestige threshold and XP below the next level requirement.");
        }
        const result = await client.query<PlayerRow>(`
            SELECT user_id, level, prestige, experience FROM guild_level_players
            WHERE guild_id = $1 AND user_id = $2 FOR UPDATE
        `, [guildId, before.userId]);
        const current = result.rows[0] && playerFromRow(result.rows[0]);
        if (!current || current.level !== before.level || current.prestige !== before.prestige || current.experience !== before.experience) {
            await client.query("ROLLBACK");
            return false;
        }
        await client.query(`
            UPDATE guild_level_players SET level = $3, prestige = $4, experience = $5
            WHERE guild_id = $1 AND user_id = $2
        `, [guildId, after.userId, after.level, after.prestige, after.experience]);
        await enqueueCrossedRewards(client, guildId, current, after, false, allowedRoles);
        await client.query("COMMIT");
        return true;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}
