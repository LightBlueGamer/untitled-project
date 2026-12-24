import { getPool } from "../../core/database.js";
import { getCompanion } from "../../resources/companions.js";
import { items } from "../../resources/items.js";
import { Rarity } from "../../resources/rarities.js";
import { createEventNotification } from "./notifications.js";
import { recordDailyWorth } from "./netWorth.js";

export interface WeekSummary {
    experience: number;
    moneyBefore: number;
    moneyAfter: number;
    worthBefore: number;
    worthAfter: number;
    duelsWon: number;
    duelsLost: number;
    duelsDrawn: number;
    casinoBets: number;
    casinoNet: number;
    finds: readonly { kind: "item" | "companion"; key: string }[];
}

const amount = (value: number) => Math.round(value).toLocaleString("en-US");
const change = (value: number) => {
    const rounded = Math.round(value);
    return rounded === 0 ? "no change" : `${rounded > 0 ? "+" : "−"}$${Math.abs(rounded).toLocaleString("en-US")}`;
};

function bestFind(finds: WeekSummary["finds"]): { name: string; rarity: Rarity } | null {
    const order = Object.values(Rarity);
    let best: { name: string; rarity: Rarity; price: number } | null = null;
    for (const { kind, key } of finds) {
        const item = kind === "item" && Object.hasOwn(items, key) ? items[key] : undefined;
        const asset = kind === "companion" ? getCompanion(key) : item;
        if (!asset) continue;
        const candidate = { name: asset.name, rarity: asset.rarity, price: item?.price ?? Infinity };
        const difference = best ? order.indexOf(candidate.rarity) - order.indexOf(best.rarity) : 1;
        if (difference > 0 || (difference === 0 && candidate.price > best!.price)) best = candidate;
    }
    return best;
}

export function weeklyRecapMessage(week: WeekSummary): string | null {
    const duels = week.duelsWon + week.duelsLost + week.duelsDrawn;
    const best = bestFind(week.finds);
    if (week.experience <= 0 && !duels && !week.casinoBets && !best && Math.round(week.moneyAfter - week.moneyBefore) === 0) return null;
    const parts = [
        `XP gained: ${amount(Math.max(0, week.experience))}.`,
        `Money: ${change(week.moneyAfter - week.moneyBefore)} (now $${amount(week.moneyAfter)}).`,
        `Net worth: ${change(week.worthAfter - week.worthBefore)} (now $${amount(week.worthAfter)}).`,
    ];
    if (best) parts.push(`Best new addition: ${best.name} (${best.rarity}).`);
    if (duels) parts.push(`Duels: ${week.duelsWon} won, ${week.duelsLost} lost${week.duelsDrawn ? `, ${week.duelsDrawn} drawn` : ""}.`);
    if (week.casinoBets) parts.push(`Casino: ${change(week.casinoNet)}.`);
    return parts.join(" ");
}

const dayLabel = (day: Date) => day.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export async function sendWeeklyRecaps(now = new Date()): Promise<number> {
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (now.getUTCDay() + 6) % 7));
    const start = new Date(end.getTime() - 7 * 24 * 60 * 60_000);
    const day = (date: Date) => date.toISOString().slice(0, 10);
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const claimed = await client.query("INSERT INTO weekly_recaps (week_start) VALUES ($1::date) ON CONFLICT DO NOTHING", [day(start)]);
        if (!claimed.rowCount) {
            await client.query("COMMIT");
            return 0;
        }
        const weeks = await client.query<{
            player_id: string; experience: number; money_before: number; money_after: number; worth_before: number; worth_after: number;
            duels_won: number; duels_lost: number; duels_drawn: number; casino_bets: number; casino_net: number; finds: WeekSummary["finds"];
        }>(
            `WITH totals AS (
                SELECT player_id, day, total_experience, wallet + base_money AS money,
                    wallet + items + companions + base_money + base_items + base_companions AS worth
                FROM player_daily_worth WHERE day BETWEEN $1::date AND $2::date + 6
            ), before AS (
                SELECT DISTINCT ON (player_id) * FROM totals WHERE day < $1::date + 3 ORDER BY player_id, day
            ), after AS (
                SELECT DISTINCT ON (player_id) * FROM totals WHERE day >= $2::date ORDER BY player_id, day
            ), duels AS (
                SELECT player_id, count(*) FILTER (WHERE result = 'win')::int AS won, count(*) FILTER (WHERE result = 'loss')::int AS lost,
                    count(*) FILTER (WHERE result = 'draw')::int AS drawn
                FROM (
                    SELECT player_one AS player_id, state->>'result' AS result FROM companion_duels
                    WHERE status = 'finished' AND finished_at >= $3 AND finished_at < $4
                    UNION ALL
                    SELECT player_two, CASE state->>'result' WHEN 'win' THEN 'loss' WHEN 'loss' THEN 'win' ELSE state->>'result' END
                    FROM companion_duels WHERE status = 'finished' AND finished_at >= $3 AND finished_at < $4
                ) results GROUP BY player_id
            ), casino AS (
                SELECT user_id AS player_id, count(*)::int AS bets, sum(payout - bet)::float8 AS net
                FROM casino_bets WHERE created_at >= $3 AND created_at < $4 GROUP BY user_id
            ), finds AS (
                SELECT player_id, jsonb_agg(jsonb_build_object('kind', kind, 'key', asset_key) ORDER BY kind, asset_key) AS finds
                FROM asset_acquisitions WHERE acquired_at >= $3 AND acquired_at < $4 GROUP BY player_id
            )
            SELECT before.player_id, (after.total_experience - before.total_experience)::float8 AS experience,
                before.money::float8 AS money_before, after.money::float8 AS money_after,
                before.worth::float8 AS worth_before, after.worth::float8 AS worth_after,
                COALESCE(duels.won, 0) AS duels_won, COALESCE(duels.lost, 0) AS duels_lost, COALESCE(duels.drawn, 0) AS duels_drawn,
                COALESCE(casino.bets, 0) AS casino_bets, COALESCE(casino.net, 0) AS casino_net, COALESCE(finds.finds, '[]'::jsonb) AS finds
            FROM before JOIN after USING (player_id)
            LEFT JOIN duels USING (player_id) LEFT JOIN casino USING (player_id) LEFT JOIN finds USING (player_id)
            ORDER BY before.player_id`,
            [day(start), day(end), start, end],
        );
        const title = `Your week: ${dayLabel(start)} – ${dayLabel(new Date(end.getTime() - 1))}`;
        let sent = 0;
        for (const row of weeks.rows) {
            const message = weeklyRecapMessage({
                experience: row.experience, moneyBefore: row.money_before, moneyAfter: row.money_after,
                worthBefore: row.worth_before, worthAfter: row.worth_after, duelsWon: row.duels_won, duelsLost: row.duels_lost,
                duelsDrawn: row.duels_drawn, casinoBets: row.casino_bets, casinoNet: row.casino_net, finds: row.finds,
            });
            if (!message) continue;
            await createEventNotification(client, row.player_id, "weekly_recap", title, message, "/profile");
            sent++;
        }
        await client.query("COMMIT");
        return sent;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function tickDailyWorth(): Promise<void> {
    await recordDailyWorth();
    await sendWeeklyRecaps();
}
