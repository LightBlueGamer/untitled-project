import { randomUUID } from "node:crypto";
import { getPool } from "../../core/database.js";
import { getIndividualCompanionTeam } from "./teamStorage.js";
import { BATTLE_RULES, companionBattleView, newCompanionBattle, playCompanionRound, type BattleAction, type CompanionBattle } from "./companionBattle.js";
import { notDeletedPlayer } from "../players/deletedPlayers.js";

export class BattleRequestError extends Error {
    constructor(message: string, public status: number) { super(message); }
}

interface BattleRow { id: string; revision: number; state: CompanionBattle }

export async function initializeCompanionBattles(): Promise<void> {
    await getPool().query(`
        CREATE TABLE IF NOT EXISTS companion_battles (
            player_id TEXT PRIMARY KEY REFERENCES players(id),
            id UUID NOT NULL UNIQUE,
            revision INTEGER NOT NULL DEFAULT 0,
            state JSONB NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS companion_practice_discord_messages (
            channel_id TEXT NOT NULL, message_id TEXT NOT NULL,
            player_id TEXT NOT NULL REFERENCES players(id), battle_id UUID NOT NULL,
            PRIMARY KEY (channel_id, message_id)
        )
    `);
}

function view(row: BattleRow) {
    return { id: row.id, revision: row.revision, rules: BATTLE_RULES, battle: companionBattleView(row.state) };
}

export async function getBattle(playerId: string) {
    const result = await getPool().query<BattleRow>(
        "SELECT id, revision, state FROM companion_battles WHERE player_id = $1", [playerId],
    );
    return result.rows[0] && !result.rows[0].state.result ? view(result.rows[0]) : null;
}

export async function startBattle(playerId: string, discordMessage?: { channelId: string; messageId: string }) {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const player = await client.query("SELECT id FROM players WHERE id = $1 FOR UPDATE", [playerId]);
        if (!player.rowCount) throw new BattleRequestError("Player not found.", 404);
        const duel = await client.query(
            "SELECT 1 FROM companion_duels WHERE status='active' AND (player_one=$1 OR player_two=$1) LIMIT 1", [playerId],
        );
        if (duel.rowCount) throw new BattleRequestError("Finish or forfeit your current battle first.", 409);
        const existing = await client.query<BattleRow>(
            "SELECT id, revision, state FROM companion_battles WHERE player_id = $1 FOR UPDATE", [playerId],
        );
        if (existing.rows[0] && !existing.rows[0].state.result) {
            throw new BattleRequestError("Finish or forfeit your current battle first.", 409);
        }
        const state = newCompanionBattle(await getIndividualCompanionTeam(playerId, client));
        const opponent = await client.query<{ id: string; name: string }>(
            `SELECT id, btrim(data->>'name') AS name FROM players
             WHERE id <> $1 AND ${notDeletedPlayer()} AND btrim(COALESCE(data->>'name', '')) <> ''
             ORDER BY random() LIMIT 1`, [playerId],
        );
        state.opponent = opponent.rows[0] ?? { id: null, name: "Arena Challenger" };
        const row: BattleRow = { id: randomUUID(), revision: 0, state };
        await client.query(
            `INSERT INTO companion_battles (player_id, id, revision, state)
             VALUES ($1, $2, 0, $3::jsonb)
             ON CONFLICT (player_id) DO UPDATE SET id = EXCLUDED.id, revision = 0,
                 state = EXCLUDED.state, updated_at = now()`,
            [playerId, row.id, JSON.stringify(state)],
        );
        if (discordMessage) await client.query(`
            INSERT INTO companion_practice_discord_messages (channel_id,message_id,player_id,battle_id)
            VALUES ($1,$2,$3,$4)
        `, [discordMessage.channelId, discordMessage.messageId, playerId, row.id]);
        await client.query("COMMIT");
        return view(row);
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function trackDiscordPracticeMessage(playerId: string, battleId: string, channelId: string, messageId: string): Promise<void> {
    const result = await getPool().query(`
        INSERT INTO companion_practice_discord_messages (channel_id,message_id,player_id,battle_id)
        SELECT $3,$4,player_id,id FROM companion_battles
        WHERE player_id=$1 AND id=$2 AND state->>'result' IS NULL
    `, [playerId, battleId, channelId, messageId]);
    if (!result.rowCount) throw new BattleRequestError("Practice battle has ended or changed.", 409);
}

export async function getDiscordPracticeMessages() {
    const result = await getPool().query<{
        channel_id: string; message_id: string; player_id: string; battle_id: string; player_name: string;
        id: string | null; revision: number | null; state: CompanionBattle | null;
    }>(`
        SELECT m.*, COALESCE(NULLIF(btrim(p.data->>'name'),''),'Player') AS player_name,
            b.id, b.revision, b.state
        FROM companion_practice_discord_messages m JOIN players p ON p.id=m.player_id
        LEFT JOIN companion_battles b ON b.player_id=m.player_id AND b.id=m.battle_id
    `);
    return result.rows.map(row => ({
        channelId: row.channel_id, messageId: row.message_id, playerId: row.player_id,
        battleId: row.battle_id, playerName: row.player_name,
        revealedPlayerSlots: row.state?.revealedPlayerSlots ?? (row.state ? [row.state.player.active] : []),
        match: row.id && row.revision !== null && row.state ? view({ id: row.id, revision: row.revision, state: row.state }) : null,
    }));
}

export async function removeDiscordPracticeMessage(channelId: string, messageId: string, battleId: string): Promise<void> {
    await getPool().query(`
        DELETE FROM companion_practice_discord_messages WHERE channel_id=$1 AND message_id=$2 AND battle_id=$3
    `, [channelId, messageId, battleId]);
}

export async function updateBattle(playerId: string, id: string, revision: number, action: BattleAction | "forfeit") {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const result = await client.query<BattleRow>(
            "SELECT id, revision, state FROM companion_battles WHERE player_id = $1 FOR UPDATE", [playerId],
        );
        const row = result.rows[0];
        if (!row || row.id !== id) throw new BattleRequestError("Battle not found.", 404);
        if (row.revision !== revision) throw new BattleRequestError("Battle changed. Refresh and try again.", 409);
        if (row.state.result) throw new BattleRequestError("This battle has ended.", 409);
        if (action === "forfeit") {
            row.state.result = "forfeit";
            row.state.botAction = null;
            row.state.log = ["You forfeited the battle."];
            row.state.events = [];
        } else playCompanionRound(row.state, action);
        row.revision++;
        await client.query(
            "UPDATE companion_battles SET state = $2::jsonb, revision = $3, updated_at = now() WHERE player_id = $1",
            [playerId, JSON.stringify(row.state), row.revision],
        );
        await client.query("COMMIT");
        return view(row);
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}
