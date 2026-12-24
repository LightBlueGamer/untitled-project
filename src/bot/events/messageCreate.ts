import {
    type GuildTextBasedChannel,
    type Message,
} from "discord.js";
import Player, { PlayerConflictError, type MessageRewardResult } from "../../classes/Player.js";
import { handleEncounterMessage } from "../companionEncounters.js";
import { debugLog, isDebugEnabled } from "../../web/debugSettings.js";
import { announceLevelUp, levelUpMessage } from "../levelUp.js";
import { awardGuildMessageXp } from "../../game/guilds/guildLevelStorage.js";
import { getLootboxBonuses, savePlayerWithLootbox } from "../../game/items/lootboxStorage.js";
import { lootboxDropChance, rollLootboxRarity } from "../../resources/lootboxes.js";
import { type Rarity } from "../../resources/rarities.js";
import { playerMention } from "../playerName.js";
import { getVoteMultiplier } from "../../game/players/voteStorage.js";
import { createStartFlowComponents, createStartFlowEmbed } from "../commands/start.js";

const cd = new Set<string>();

export default {
    name: "messageCreate",
    once: false,
    async execute(message: Message) {
        const { member } = message;

        if (!member || member.user.bot) return;
        try {
            if (await handleEncounterMessage(message)) return;
        } catch (error) {
            console.error("Failed to process companion encounter:", error);
        }
        if (message.guildId && message.guild) {
            try {
                const progression = await awardGuildMessageXp(message.guildId, member.id, Math.floor(Math.random() * 26) + 15);
                if (progression && progression.levelsGained > 0) {
                    const summary = progression.prestiged
                        ? `reached server prestige ${progression.player.prestige}!`
                        : `reached server level ${progression.player.level}!`;
                    await announceLevelUp(message.guild, {
                        content: `${String(member)}, ${summary}`,
                        allowedMentions: { users: [member.id] },
                    }, async content => {
                        const announcement = await (message.channel as GuildTextBasedChannel).send(content);
                        return () => announcement.delete();
                    }, progression.settings.channelId);
                }
            } catch (error) {
                console.error("Failed to award or announce server message XP:", error);
            }
        }
        if (!cd.has(member.id)) {
            cd.add(member.id);
            let result: MessageRewardResult;
            let showFirstSessionFlow: boolean;
            let lootbox: Rarity | null;
            let dropChance: number;
            const rolls = new Map<string, number>();
            const random = (key: string) => {
                if (!rolls.has(key)) rolls.set(key, Math.random());
                return rolls.get(key)!;
            };
            try {
                for (let attempt = 0; ; attempt++) {
                    const player = await Player.get(member.id, message.client);
                    result = player.assignRandomExperienceAndBalance(random, await getVoteMultiplier(player.id));
                    showFirstSessionFlow = result.didLevelUp && !player.hasSeenFirstSessionFlow;
                    const bonuses = await getLootboxBonuses(player.id);
                    dropChance = lootboxDropChance(player.lootboxDropMultiplier * bonuses.lootboxDrop);
                    lootbox = random("lootbox-drop") < dropChance
                        ? rollLootboxRarity("message", player.prestigeLevel, player.lootboxRarityMultiplier * bonuses.lootboxRarity,
                            () => random("lootbox-rarity"))
                        : null;
                    try {
                        if (lootbox) await savePlayerWithLootbox(player, lootbox);
                        else await player.save();
                        break;
                    } catch (error) {
                        if (!(error instanceof PlayerConflictError) || attempt >= 2) throw error;
                    }
                }
            } catch (error) {
                cd.delete(member.id);
                console.error("Failed to award message rewards:", error);
                return;
            }
            setTimeout(() => {
                cd.delete(member.id);
            }, 30 * 1000);
            const {
                didLevelUp,
            } = result;
            debugLog("rewards", message.channelId,
                `Channel ${message.channelId}, player ${member.id}: ${result.experienceAwarded} XP, ${result.balanceAwarded} money, ${result.skillPointsGained + result.bonusSkillPoints} skill points`,
                { userId: member.id, username: member.user.username, guild: message.guild?.name,
                    channel: message.channel && "name" in message.channel ? message.channel.name ?? undefined : undefined });
            debugLog("lootboxes", message.channelId,
                `Message lootbox chance: ${Number((dropChance * 100).toPrecision(6))}% (1 in ${Number((1 / dropChance).toPrecision(6))}); ${lootbox ? `awarded ${lootbox} lootbox` : "no lootbox"}`,
                { userId: member.id, username: member.user.username, guild: message.guild?.name,
                    channel: message.channel && "name" in message.channel ? message.channel.name ?? undefined : undefined });

            if (process.env.DEVELOPER_ID && member.id === process.env.DEVELOPER_ID) {
                try {
                    if (await isDebugEnabled("reward_dm")) {
                        await member.user.send(
                            `Message reward in ${message.guild?.name ?? "server"} (channel ${message.channelId}): ${result.experienceAwarded.toLocaleString()} XP and $${result.balanceAwarded.toLocaleString()}.`,
                        );
                    }
                } catch (error) {
                    console.error("Failed to send developer message reward DM:", error);
                }
            }

            if (lootbox) {
                try {
                    const announcement = await (message.channel as GuildTextBasedChannel).send({
                        content: `${playerMention(result.player.name, String(member), result.player.anonymous)} found a **${lootbox} lootbox**! Use \`/lootbox list\` to view it and \`/lootbox open\` to open it.`,
                    });
                    const timeout = setTimeout(() => {
                        void announcement.delete().catch(error => console.error("Failed to delete temporary lootbox announcement:", error));
                    }, 60_000);
                    timeout.unref?.();
                } catch (error) {
                    console.error("Failed to announce saved lootbox:", error);
                }
            }
            for (const reward of result.specialRewards.filter((item) => item.announce)) {
                const rewards = [
                    reward.balance ? `$${reward.balance.toLocaleString()}` : null,
                    reward.experience ? `${reward.experience.toLocaleString()} XP` : null,
                    reward.skillPoints ? `${reward.skillPoints.toLocaleString()} skill point${reward.skillPoints === 1 ? "" : "s"}` : null,
                ].filter((item): item is string => item !== null);
                await (message.channel as GuildTextBasedChannel).send({
                    content: `${playerMention(result.player.name, String(member), result.player.anonymous)}, ${reward.name}! You found ${rewards.join(" and ")}!`,
                });
            }

            if (didLevelUp) {
                try {
                    await announceLevelUp(message.guild, levelUpMessage(String(member), result), async content => {
                        const announcement = await (message.channel as GuildTextBasedChannel).send(content);
                        return () => announcement.delete();
                    });
                } catch (error) {
                    console.error("Failed to announce player level-up:", error);
                }
            }
            if (showFirstSessionFlow) {
                const guide = {
                    content: `${playerMention(result.player.name, String(member), result.player.anonymous)}, welcome! You leveled up to level ${result.currentLevel}! This first-session guide stays here, and you can run \`/start\` any time to restart it.`,
                    embeds: [createStartFlowEmbed()],
                    components: createStartFlowComponents(member.id),
                    allowedMentions: { users: [member.id] },
                };
                try {
                    await (message.channel as GuildTextBasedChannel).send(guide);
                } catch (error) {
                    console.error("Failed to send first-session guide in the channel; trying DMs:", error);
                    try {
                        await member.user.send(guide);
                    } catch (dmError) {
                        console.error("Failed to send first-session guide by DM; it will retry on the next level-up:", dmError);
                        return;
                    }
                }
                result.player.markFirstSessionFlowSeen();
                try {
                    await result.player.save();
                } catch (error) {
                    console.error("Failed to save first-session guide delivery:", error);
                }
            }
        }
    },
};