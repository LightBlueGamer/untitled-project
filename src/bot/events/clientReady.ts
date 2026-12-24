import { Client, ActivityType, Events, type Guild } from "discord.js";
import { restoreCompanionEncounters } from "../companionEncounters.js";
import { getHumanMemberIds, publishWebsiteDiscordStats } from "../siteStats.js";
import { startDiscordDuelUpdates } from "../companionDuels.js";
import { startGuildRewardWorker } from "../guildRewardWorker.js";
import { startDiscordTradeUpdates } from "../tradeUpdates.js";
import { getCache } from "../../core/database.js";
import { adminStatusChannel, botHeartbeatKey } from "../../admin/adminStatus.js";
import { botActivityText } from "../activityText.js";
import { recordOpsEvent } from "../../core/opsEvents.js";

export default {
    name: "clientReady",
    once: true,
    async execute(client: Client) {
        void recordOpsEvent({ source: "bot", kind: "bot_start", title: "Bot online", body: `Logged in as ${client.user?.tag ?? "the bot"} in ${client.guilds.cache.size} servers.` });
        if (!client.user) return console.error(`No client user was found.`);
        const publishHeartbeat = async () => {
            await getCache().multi().set(botHeartbeatKey, JSON.stringify({
                updatedAt: new Date().toISOString(),
                uptimeSeconds: process.uptime(),
                ready: client.isReady(),
                guildCount: client.guilds.cache.size,
            }), { EX: 30 }).publish(adminStatusChannel, "bot").exec();
        };
        const heartbeat = () => {
            void publishHeartbeat().catch(error => console.error("Failed to publish bot heartbeat:", error));
        };
        heartbeat();
        setInterval(heartbeat, 10_000).unref();
        for (const event of [Events.ClientReady, Events.ShardReady, Events.ShardDisconnect, Events.ShardReconnecting, Events.ShardResume, Events.GuildCreate, Events.GuildDelete] as const) {
            client.on(event, heartbeat);
        }
        startDiscordDuelUpdates(client);
        startDiscordTradeUpdates(client);
        startGuildRewardWorker(client);
        try {
            await restoreCompanionEncounters(client);
        } catch (error) {
            console.error("Failed to restore companion encounters:", error);
        }

        const membersByGuild = new Map<string, Set<string>>();
        const publishStats = () => {
            if (membersByGuild.size !== client.guilds.cache.size) return;
            void publishWebsiteDiscordStats(client, membersByGuild).catch(error => {
                console.error("Failed to publish website Discord stats:", error);
            });
        };
        const refreshGuildMembers = async (guild: Guild) => {
            try {
                membersByGuild.set(guild.id, await getHumanMemberIds(guild));
                if (membersByGuild.size === client.guilds.cache.size) {
                    await publishWebsiteDiscordStats(client, membersByGuild);
                }
            } catch (error) {
                console.error("Failed to refresh website member stats for guild %s:", guild.id, error);
            }
        };
        const refreshMissingGuildMembers = async () => {
            for (const guild of client.guilds.cache.values()) {
                if (!membersByGuild.has(guild.id)) await refreshGuildMembers(guild);
            }
        };

        try {
            for (const guild of client.guilds.cache.values()) {
                membersByGuild.set(guild.id, await getHumanMemberIds(guild));
            }
            await publishWebsiteDiscordStats(client, membersByGuild);
        } catch (error) {
            console.error("Failed to publish initial website Discord stats:", error);
        }

        client.on(Events.GuildMemberAdd, member => {
            if (member.user.bot) return;
            membersByGuild.get(member.guild.id)?.add(member.id);
            publishStats();
        });
        client.on(Events.GuildMemberRemove, member => {
            membersByGuild.get(member.guild.id)?.delete(member.id);
            publishStats();
        });
        client.on(Events.GuildCreate, guild => {
            void refreshGuildMembers(guild);
            void recordOpsEvent({ source: "bot", kind: "guild_join", title: `Added to ${guild.name}`,
                body: `${guild.memberCount} members. Now in ${client.guilds.cache.size} servers.` });
        });
        client.on(Events.GuildDelete, guild => {
            membersByGuild.delete(guild.id);
            publishStats();
            void recordOpsEvent({ source: "bot", kind: "guild_leave", title: `Removed from ${guild.name ?? guild.id}`,
                body: `Now in ${client.guilds.cache.size} servers.` });
        });
        setInterval(() => {
            if (membersByGuild.size !== client.guilds.cache.size) {
                void refreshMissingGuildMembers();
            } else {
                publishStats();
            }
        }, 15 * 60 * 1000);

        const updateActivity = () => {
            client.user?.setPresence({
                status: "online",
                activities: [
                    {
                        name: `CustomStatus`,
                        type: ActivityType.Custom,
                        state: botActivityText(client.guilds.cache.size,
                            client.guilds.cache.reduce((total, guild) => total + guild.memberCount, 0)),
                    },
                ],
            });
        };
        updateActivity();
        setInterval(updateActivity, 1000 * 15);

        console.log(`Bot is running as ${client.user.username}.`);
    },
};