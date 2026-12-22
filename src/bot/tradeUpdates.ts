import { DiscordAPIError, type Client } from "discord.js";
import { getPool } from "../core/database.js";
import { tradeView } from "./commands/trade.js";
import { websiteUrl } from "./website.js";
import { ADVISORY_LOCKS } from "../core/advisoryLocks.js";

type TrackedMessage = {
    trade_id: string; inviter: string; guild_id: string; channel_id: string; message_id: string; revision: number;
};

let updating = false;

export async function syncDiscordTrades(client: Client): Promise<void> {
    if (updating) return;
    updating = true;
    const lock = await getPool().connect().catch(error => { updating = false; throw error; });
    let locked = false;
    try {
        const acquired = await lock.query<{ acquired: boolean }>("SELECT pg_try_advisory_lock($1) AS acquired", [ADVISORY_LOCKS.discordTradeSync]);
        locked = acquired.rows[0].acquired;
        if (!locked) return;
        const messages = await getPool().query<TrackedMessage>(`
            SELECT t.id::text AS trade_id,t.inviter,t.revision,m.guild_id,m.channel_id,m.message_id
            FROM trade_discord_messages m JOIN trades t ON t.id=m.trade_id
            WHERE m.last_revision <> t.revision ORDER BY m.message_id
        `);
        for (const row of messages.rows) {
            try {
                const channel = await client.channels.fetch(row.channel_id);
                if (!channel || !channel.isTextBased() || !("messages" in channel)) throw new Error(`Cannot access trade channel ${row.channel_id}`);
                const message = await channel.messages.fetch(row.message_id);
                await message.edit({ content: "", ...await tradeView(row.inviter, row.trade_id, 0, true) });
                await getPool().query("UPDATE trade_discord_messages SET last_revision=$2 WHERE message_id=$1", [row.message_id, row.revision]);
            } catch (error) {
                if (error instanceof DiscordAPIError && (error.code === 10003 || error.code === 10008)) {
                    await getPool().query("DELETE FROM trade_discord_messages WHERE message_id=$1", [row.message_id]);
                    console.warn("Removed unavailable Discord trade message %s.", row.message_id);
                } else console.error("Failed to update Discord trade message %s:", row.message_id, error);
            }
        }

        const notifications = await getPool().query<{
            trade_id: string; user_id: string; guild_id: string | null; channel_id: string | null; message_id: string | null;
        }>(`
            SELECT n.trade_id::text,n.user_id,m.guild_id,m.channel_id,m.message_id
            FROM trade_discord_notifications n JOIN trades t ON t.id=n.trade_id
            LEFT JOIN LATERAL (SELECT guild_id,channel_id,message_id FROM trade_discord_messages
                WHERE trade_id=t.id ORDER BY message_id LIMIT 1) m ON true
            WHERE n.delivered_at IS NULL AND n.next_attempt<=clock_timestamp() AND t.status='active'
            ORDER BY n.next_attempt LIMIT 50
        `);
        for (const row of notifications.rows) {
            try {
                const discord = row.guild_id && row.channel_id && row.message_id
                    ? `\nDiscord: https://discord.com/channels/${row.guild_id}/${row.channel_id}/${row.message_id}` : "";
                const user = await client.users.fetch(row.user_id);
                await user.send(`You have an active trade.\nWebsite: ${websiteUrl(`/trade?id=${row.trade_id}`)}${discord}\nUse /trade view to check it in Discord.`);
                await getPool().query(`UPDATE trade_discord_notifications SET delivered_at=clock_timestamp(),last_error=NULL
                    WHERE trade_id=$1 AND user_id=$2`, [row.trade_id, row.user_id]);
            } catch (error) {
                console.error("Failed to send active trade DM to %s:", row.user_id, error);
                const message = error instanceof Error ? error.message.slice(0, 240) : "Unknown Discord error";
                await getPool().query(`UPDATE trade_discord_notifications SET attempts=attempts+1,last_error=$3,
                    next_attempt=clock_timestamp()+interval '5 minutes' WHERE trade_id=$1 AND user_id=$2`,
                [row.trade_id, row.user_id, message]);
            }
        }
    } finally {
        try {
            if (locked) await lock.query("SELECT pg_advisory_unlock($1)", [ADVISORY_LOCKS.discordTradeSync]);
        } finally {
            lock.release();
            updating = false;
        }
    }
}

export function startDiscordTradeUpdates(client: Client): void {
    const tick = () => { void syncDiscordTrades(client).catch(error => console.error("Failed to synchronize Discord trades:", error)); };
    tick();
    setInterval(tick, 2000).unref();
}
