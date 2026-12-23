import { getPool } from "../../core/database.js";
import { voteBoost, voteMilestones, voteStreakWindowMs } from "../../resources/votes.js";
import type { PoolClient } from "pg";
import { ADVISORY_LOCKS } from "../../core/advisoryLocks.js";

export interface VoteEvent {
    id: string;
    playerId: string;
    createdAt: Date;
}

export interface VoteReward {
    crateCount: number;
    multiplier: number;
    durationMinutes: number;
}

export interface VoteStatus {
    total_votes: number;
    streak: number;
    last_vote_at: Date | null;
    boost_multiplier: number;
    boost_expires_at: Date | null;
}

export async function initializeVoteStorage(): Promise<void> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.voteSetup]);
        await client.query(`
        CREATE TABLE IF NOT EXISTS player_votes (
            player_id TEXT PRIMARY KEY,
            total_votes INTEGER NOT NULL DEFAULT 0,
            streak INTEGER NOT NULL DEFAULT 0,
            last_vote_at TIMESTAMPTZ,
            boost_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1,
            boost_expires_at TIMESTAMPTZ
        );
        CREATE TABLE IF NOT EXISTS vote_events (
            id TEXT PRIMARY KEY,
            player_id TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL
        );
        CREATE TABLE IF NOT EXISTS player_vote_crates (
            id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            player_id TEXT NOT NULL,
            streak INTEGER NOT NULL CHECK (streak > 0),
            pending_reward JSONB
        );
        CREATE INDEX IF NOT EXISTS player_vote_crates_player_idx ON player_vote_crates (player_id, id);
        `);
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function recordVote(vote: VoteEvent): Promise<VoteReward | "duplicate"> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const inserted = await client.query(
            "INSERT INTO vote_events (id, player_id, created_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id",
            [vote.id, vote.playerId, vote.createdAt],
        );
        if (!inserted.rowCount) {
            await client.query("COMMIT");
            return "duplicate";
        }
        await client.query("INSERT INTO player_votes (player_id) VALUES ($1) ON CONFLICT DO NOTHING", [vote.playerId]);
        const state = await client.query<VoteStatus>(
            "SELECT * FROM player_votes WHERE player_id = $1 FOR UPDATE", [vote.playerId],
        );
        const previous = state.rows[0];
        const elapsed = previous.last_vote_at ? vote.createdAt.getTime() - previous.last_vote_at.getTime() : null;
        if (elapsed !== null && elapsed < 0) {
            const total = previous.total_votes + 1;
            const crateCount = voteMilestones.some(value => value === total) ? 2 : 1;
            await client.query("UPDATE player_votes SET total_votes = $2 WHERE player_id = $1", [vote.playerId, total]);
            await client.query(
                "INSERT INTO player_vote_crates (player_id, streak) SELECT $1, $2 FROM generate_series(1, $3)",
                [vote.playerId, Math.max(1, previous.streak), crateCount],
            );
            await client.query("COMMIT");
            return { crateCount, multiplier: previous.boost_multiplier, durationMinutes: 0 };
        }
        const streak = elapsed !== null && elapsed < voteStreakWindowMs ? previous.streak + 1 : 1;
        const total = previous.total_votes + 1;
        const milestone = voteMilestones.some(value => value === total);
        const crateCount = milestone ? 2 : 1;
        const boost = voteBoost(streak, milestone);
        await client.query(
            `UPDATE player_votes SET total_votes = $2, streak = $3, last_vote_at = $4,
                boost_multiplier = $5, boost_expires_at = now() + ($6 * interval '1 minute')
             WHERE player_id = $1`,
            [vote.playerId, total, streak, vote.createdAt, boost.multiplier, boost.durationMinutes],
        );
        await client.query(
            "INSERT INTO player_vote_crates (player_id, streak) SELECT $1, $2 FROM generate_series(1, $3)",
            [vote.playerId, streak, crateCount],
        );
        await client.query("COMMIT");
        return { crateCount, ...boost };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function getVoteStatus(playerId: string): Promise<(VoteStatus & { boost_active: boolean | null }) | null> {
    const result = await getPool().query<VoteStatus & { boost_active: boolean | null }>(
        "SELECT *, boost_expires_at > now() AS boost_active FROM player_votes WHERE player_id = $1", [playerId],
    );
    return result.rows[0] ?? null;
}

export async function getVoteMultiplier(playerId: string, client?: PoolClient): Promise<number> {
    const sql = "SELECT boost_multiplier AS multiplier FROM player_votes WHERE player_id = $1 AND boost_expires_at > now()";
    const result = client
        ? await client.query<{ multiplier: number }>(sql, [playerId])
        : await getPool().query<{ multiplier: number }>(sql, [playerId]);
    return result.rows[0]?.multiplier ?? 1;
}
