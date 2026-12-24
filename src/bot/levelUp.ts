import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type Guild, type MessageCreateOptions } from "discord.js";
import type { ExperienceResult } from "../classes/Player.js";
import { getGuildLevelSettings } from "../game/guilds/guildLevelStorage.js";
import { websiteUrl } from "./website.js";
import { playerMention } from "./playerName.js";

type LevelAnnouncement = Pick<MessageCreateOptions, "content" | "components" | "allowedMentions">;

export function levelUpMessage(mention: string, result: ExperienceResult) {
    const { player, previousLevel, currentLevel, skillPointsGained } = result;
    const { canPrestige, currentRequirement } = player.prestigeInfo;
    const prestigeNotice = canPrestige && previousLevel < currentRequirement && currentLevel >= currentRequirement
        ? " You can now prestige using the /prestige command!" : "";
    const components = skillPointsGained > 0
        ? [new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setLabel("Open skill tree").setStyle(ButtonStyle.Link).setURL(websiteUrl("/skills")),
        )]
        : [];
    return {
        content: `${playerMention(player.name, mention, player.anonymous)}, congratulations! You've leveled up to level ${currentLevel} and earned ${skillPointsGained} skill point${skillPointsGained === 1 ? "" : "s"}! 🎉${prestigeNotice}`,
        components,
    };
}

export function expireLevelUpMessage(deleteMessage: () => Promise<unknown>): void {
    setTimeout(() => {
        void deleteMessage().catch((error: unknown) => console.error("Failed to delete level-up message:", error));
    }, 120_000);
}

export async function announceLevelUp(
    guild: Guild | null | undefined,
    message: LevelAnnouncement,
    fallback: (content: LevelAnnouncement) => Promise<() => Promise<unknown>>,
    configuredChannel?: string | null,
): Promise<void> {
    let channelId = configuredChannel;
    if (channelId === undefined && guild?.id) {
        try {
            channelId = (await getGuildLevelSettings(guild.id)).channelId;
        } catch (error) {
            console.error("Could not load level-up announcement settings:", error);
            await fallback({ ...message, content: `${message.content ?? ""}\nCould not load the level-up channel settings.` });
            return;
        }
    }
    if (guild && channelId) {
        try {
            const channel = await guild.channels.fetch(channelId);
            if (!channel || !channel.isSendable()) throw new Error("Configured channel is unavailable or not sendable");
            await channel.send(message);
            return;
        } catch (error) {
            console.error("Could not send level-up announcement to configured channel:", error);
            await fallback({ ...message, content: `${message.content ?? ""}\nCould not send to the configured level-up channel.` });
            return;
        }
    }
    const deleteMessage = await fallback(message);
    expireLevelUpMessage(deleteMessage);
}
