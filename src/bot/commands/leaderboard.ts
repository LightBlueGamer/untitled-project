import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SlashCommandBuilder,
    type ButtonInteraction, type ChatInputCommandInteraction,
} from "discord.js";
import Player from "../../classes/Player.js";
import { leaderboardImage } from "../ledgerImages.js";
import { websiteUrl } from "../website.js";

const pageSize = 10;

export function rankPlayers(players: readonly Player[]): Player[] {
    return [...players].sort((a, b) =>
        b.prestigeLevel - a.prestigeLevel ||
        b.level - a.level ||
        b.experience - a.experience ||
        b.balance - a.balance ||
        String(a.id).localeCompare(String(b.id)),
    );
}

export function leaderboardView(players: readonly Player[], userId: string, requestedPage: number, notice = "") {
    const pages = Math.max(1, Math.ceil(players.length / pageSize));
    const page = Math.max(0, Math.min(requestedPage, pages - 1));
    const entries = players.slice(page * pageSize, (page + 1) * pageSize);
    const userRank = players.findIndex(player => player.id === userId);
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`leaderboard:${userId}:${page}:previous`)
            .setLabel("Previous").setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
        new ButtonBuilder().setCustomId(`leaderboard:${userId}:${page}:mine`)
            .setLabel("My page").setStyle(ButtonStyle.Primary).setDisabled(userRank < 0),
        new ButtonBuilder().setCustomId(`leaderboard:${userId}:${page}:next`)
            .setLabel("Next").setStyle(ButtonStyle.Secondary).setDisabled(page === pages - 1),
        new ButtonBuilder().setLabel("View leaderboard on website").setStyle(ButtonStyle.Link)
            .setURL(websiteUrl("/leaderboard")),
    );
    const description = [
        `Leaderboard page ${page + 1} of ${pages}, ranked by prestige, level, XP and balance.`,
        ...entries.map((player, index) =>
            `#${page * pageSize + index + 1} ${player.name}: P${player.prestigeLevel}, L${player.level}, ${player.experience} XP, $${player.balance}.`),
    ].join(" ");
    return {
        content: notice || (userRank < 0 ? "You are not on the leaderboard yet. Use /profile to create your profile." : ""),
        files: [{
            attachment: leaderboardImage(entries, page * pageSize + 1, page, pages, userId),
            name: "leaderboard.png",
            description: description.slice(0, 1024),
        }],
        components: [row],
    };
}

export async function handleLeaderboardButton(interaction: ButtonInteraction): Promise<void> {
    const match = /^leaderboard:(\d{1,20}):(\d+):(previous|next|mine)$/.exec(interaction.customId);
    const page = match ? Number(match[2]) : NaN;
    if (!match || match[1] !== interaction.user.id || !Number.isSafeInteger(page)) {
        await interaction.reply({ content: "This leaderboard is invalid or does not belong to you.", flags: [MessageFlags.Ephemeral] });
        return;
    }
    await interaction.deferUpdate();
    const players = rankPlayers(await Player.findAll());
    const action = match[3];
    const userRank = players.findIndex(player => player.id === interaction.user.id);
    const requestedPage = action === "mine" && userRank >= 0
        ? Math.floor(userRank / pageSize)
        : action === "next" ? page + 1 : action === "previous" ? page - 1 : page;
    const notice = action === "mine" && userRank < 0 ? "You are no longer on the leaderboard." : "";
    await interaction.editReply({ ...leaderboardView(players, interaction.user.id, requestedPage, notice), attachments: [] });
}

export default {
    devMode: false,
    data: new SlashCommandBuilder().setName("leaderboard").setDescription("View the global leaderboard.").toJSON(),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        const players = rankPlayers(await Player.findAll());
        await interaction.editReply(leaderboardView(players, interaction.user.id, 0));
    },
};
