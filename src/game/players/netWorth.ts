import { getPool } from "../../core/database.js";
import { createTimedCache } from "../../core/timedCache.js";
import { companionWorth } from "../companions/companionWorth.js";
import { itemPrices } from "../items/itemPricing.js";
import { getItemCirculation } from "../items/itemStorage.js";
import { notDeletedPlayer } from "./deletedPlayers.js";

export interface NetWorth {
    wallet: number;
    items: number;
    companions: number;
    baseMoney: number;
    baseItems: number;
    baseCompanions: number;
    totalExperience: number;
}

export const publicWorth = (worth: Pick<NetWorth, "wallet" | "items" | "companions">) =>
    worth.wallet + worth.items + worth.companions;
export const baseWorth = (worth: Pick<NetWorth, "baseMoney" | "baseItems" | "baseCompanions">) =>
    worth.baseMoney + worth.baseItems + worth.baseCompanions;

export async function calculateNetWorths(playerId: string | null = null): Promise<Map<string, NetWorth>> {
    const pool = getPool();
    const [circulation, players, items, companions] = await Promise.all([
        getItemCirculation(),
        pool.query<{ id: string; wallet: number; experience: number; base_money: number }>(
            `SELECT p.id, COALESCE((p.data->>'balance')::float8, 0) AS wallet,
                COALESCE((p.data->>'totalExperience')::float8, (p.data->>'experience')::float8, 0) AS experience,
                COALESCE(b.money, 0)::float8 AS base_money
             FROM players p LEFT JOIN player_bases b ON b.player_id = p.id
             WHERE ${notDeletedPlayer("p.id")} AND ($1::text IS NULL OR p.id = $1)`, [playerId]),
        pool.query<{ player_id: string; item_key: string; quantity: number; in_base: boolean }>(
            `SELECT player_id, item_key, quantity, false AS in_base FROM player_items WHERE $1::text IS NULL OR player_id = $1
             UNION ALL
             SELECT player_id, item_key, quantity, true FROM base_items WHERE $1::text IS NULL OR player_id = $1`, [playerId]),
        pool.query<{ player_id: string; companion_key: string; quantity: number; potential: number; in_base: boolean }>(
            `SELECT COALESCE(player_id, base_player_id) AS player_id, companion_key, count(*)::int AS quantity,
                sum(hp + dmg + def + spd + crit)::int AS potential, player_id IS NULL AS in_base
             FROM companion_instances
             WHERE COALESCE(player_id, base_player_id) IS NOT NULL AND ($1::text IS NULL OR COALESCE(player_id, base_player_id) = $1)
             GROUP BY 1, companion_key, player_id IS NULL`, [playerId]),
    ]);
    const prices = itemPrices(circulation);
    const worths = new Map<string, NetWorth>(players.rows.map(row => [row.id, {
        wallet: row.wallet, items: 0, companions: 0, baseMoney: row.base_money, baseItems: 0, baseCompanions: 0,
        totalExperience: row.experience,
    }]));
    for (const row of items.rows) {
        const worth = worths.get(row.player_id);
        if (worth) worth[row.in_base ? "baseItems" : "items"] += (prices.get(row.item_key) ?? 0) * row.quantity;
    }
    for (const row of companions.rows) {
        const worth = worths.get(row.player_id);
        if (worth) worth[row.in_base ? "baseCompanions" : "companions"] += companionWorth(row.companion_key, row.potential, row.quantity);
    }
    return worths;
}

const leaderboardCache = createTimedCache<"all", Map<string, number>>(30_000, 1);

export function getPublicNetWorths(): Promise<Map<string, number>> {
    return leaderboardCache("all", async () =>
        new Map([...await calculateNetWorths()].map(([id, worth]) => [id, publicWorth(worth)])));
}

export async function getNetWorthProfile(playerId: string, isOwner: boolean) {
    const [worths, history] = await Promise.all([
        calculateNetWorths(playerId),
        getPool().query<{ day: string; total: number }>(
            `SELECT to_char(day, 'YYYY-MM-DD') AS day, (wallet + items + companions)::float8 AS total
             FROM player_daily_worth WHERE player_id = $1 AND day > (now() AT TIME ZONE 'UTC')::date - 365 ORDER BY day`, [playerId]),
    ]);
    const worth = worths.get(playerId);
    if (!worth) return null;
    return {
        total: publicWorth(worth), wallet: worth.wallet, items: worth.items, companions: worth.companions,
        base: isOwner ? baseWorth(worth) : null, history: history.rows,
    };
}

export async function recordDailyWorth(): Promise<number> {
    const missing = await getPool().query<{ id: string; day: string }>(
        `SELECT p.id, to_char((now() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS day FROM players p
         WHERE ${notDeletedPlayer("p.id")} AND NOT EXISTS (SELECT 1 FROM player_daily_worth w
             WHERE w.player_id = p.id AND w.day = (now() AT TIME ZONE 'UTC')::date)`,
    );
    if (!missing.rows.length) return 0;
    const worths = await calculateNetWorths();
    const rows = missing.rows.flatMap(({ id }) => {
        const worth = worths.get(id);
        return worth ? [{
            player_id: id, wallet: worth.wallet, items: worth.items, companions: worth.companions, base_money: worth.baseMoney,
            base_items: worth.baseItems, base_companions: worth.baseCompanions, total_experience: worth.totalExperience,
        }] : [];
    });
    const inserted = await getPool().query(
        `INSERT INTO player_daily_worth (player_id, day, wallet, items, companions, base_money, base_items, base_companions, total_experience)
         SELECT player_id, $2::date, wallet, items, companions, base_money, base_items, base_companions, total_experience
         FROM jsonb_to_recordset($1::jsonb) AS x(player_id text, wallet numeric, items numeric, companions numeric,
             base_money numeric, base_items numeric, base_companions numeric, total_experience numeric)
         ON CONFLICT DO NOTHING`, [JSON.stringify(rows), missing.rows[0].day],
    );
    return inserted.rowCount ?? 0;
}
