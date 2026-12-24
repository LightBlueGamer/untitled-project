import type Player from "../../classes/Player.js";
import { getPool } from "../../core/database.js";
import { notDeletedPlayer } from "./deletedPlayers.js";

export type LeaderboardEntry = Pick<Player, "id" | "name" | "prestigeLevel" | "level" | "experience" | "balance">;

export interface LeaderboardPage {
    entries: LeaderboardEntry[];
    page: number;
    pages: number;
    userRank: number | null;
}

export const leaderboardPageSize = 10;

const number = (field: string, fallback = 0) => `COALESCE((data->>'${field}')::float8, ${fallback})`;

export async function getTopRanks(userId: string): Promise<{ moneyRank: number | null; xpRank: number | null }> {
    const rank = (field: string) => `(SELECT rank FROM (
        SELECT id, row_number() OVER (ORDER BY value DESC, id COLLATE "C")::int AS rank
        FROM (SELECT id, ${number(field)} AS value FROM players WHERE ${notDeletedPlayer()}
              ORDER BY value DESC, id COLLATE "C" LIMIT 3) top
    ) ranked WHERE id = $1)`;
    const result = await getPool().query<{ money_rank: number | null; xp_rank: number | null }>(
        `SELECT ${rank("balance")} AS money_rank, ${rank("experience")} AS xp_rank`, [userId],
    );
    return { moneyRank: result.rows[0]?.money_rank ?? null, xpRank: result.rows[0]?.xp_rank ?? null };
}

export async function getLeaderboardPage(userId: string, requestedPage: number, showUser = false): Promise<LeaderboardPage> {
    const result = await getPool().query<{
        page: number; pages: number; user_rank: number | null; id: string | null; name: string;
        prestige: number; level: number; experience: number; balance: number;
    }>(
        `WITH stats AS (
            SELECT id, COALESCE(data->>'name', id) AS name, ${number("prestige")} AS prestige,
                ${number("level", 1)} AS level, ${number("experience")} AS experience, ${number("balance")} AS balance
            FROM players WHERE ${notDeletedPlayer()}
        ), ranked AS MATERIALIZED (
            SELECT *, row_number() OVER (
                ORDER BY prestige DESC, level DESC, experience DESC, balance DESC, id COLLATE "C"
            )::int AS rank FROM stats
        ), summary AS (
            SELECT GREATEST(1, CEIL(COUNT(*) / $4::numeric))::int AS pages,
                MAX(rank) FILTER (WHERE id = $1) AS user_rank
            FROM ranked
        ), target AS (
            SELECT pages, user_rank, CASE WHEN $3::boolean AND user_rank IS NOT NULL
                THEN (user_rank - 1) / $4::int
                ELSE GREATEST(0, LEAST($2::bigint, pages - 1))::int END AS page
            FROM summary
        )
        SELECT target.page, target.pages, target.user_rank, ranked.id, ranked.name,
            ranked.prestige, ranked.level, ranked.experience, ranked.balance
        FROM target LEFT JOIN ranked
            ON ranked.rank > target.page * $4::int AND ranked.rank <= (target.page + 1) * $4::int
        ORDER BY ranked.rank`,
        [userId, requestedPage, showUser, leaderboardPageSize],
    );
    const { page, pages, user_rank: userRank } = result.rows[0];
    const entries = result.rows.flatMap(row => row.id === null ? [] : [{
        id: row.id, name: row.name, prestigeLevel: row.prestige,
        level: row.level, experience: row.experience, balance: row.balance,
    }]);
    return { entries, page, pages, userRank };
}
