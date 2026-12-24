import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SlashCommandBuilder,
    type ButtonInteraction, type ChatInputCommandInteraction,
} from "discord.js";
import { getLeaderboardPage, leaderboardPageSize, type LeaderboardPage } from "../../game/players/rankings.js";
import { leaderboardImage } from "../ledgerImages.js";
import { websiteUrl } from "../website.js";

export function leaderboardView({ entries, page, pages, userRank }: LeaderboardPage, userId: string, notice = "") {
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`leaderboard:${userId}:${page}:previous`)
            .setLabel("Previous").setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
        new ButtonBuilder().setCustomId(`leaderboard:${userId}:${page}:mine`)
            .setLabel("My page").setStyle(ButtonStyle.Primary).setDisabled(userRank === null),
        new ButtonBuilder().setCustomId(`leaderboard:${userId}:${page}:next`)
            .setLabel("Next").setStyle(ButtonStyle.Secondary).setDisabled(page === pages - 1),
        new ButtonBuilder().setLabel("View leaderboard on website").setStyle(ButtonStyle.Link)
            .setURL(websiteUrl("/leaderboard")),
    );
    const description = [
        `Leaderboard page ${page + 1} of ${pages}, ranked by prestige, level, XP and balance.`,
        ...entries.map((player, index) =>
            `#${page * leaderboardPageSize + index + 1} ${player.name}: P${player.prestigeLevel}, L${player.level}, ${player.experience} XP, $${player.balance}.`),
    ].join(" ");
    return {
        content: notice || (userRank === null ? "You are not on the leaderboard yet. Use /profile to create your profile." : ""),
        files: [{
            attachment: leaderboardImage(entries, page * leaderboardPageSize + 1, page, pages, userId),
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
    const action = match[3];
    const requestedPage = action === "next" ? page + 1 : action === "previous" ? page - 1 : page;
    const board = await getLeaderboardPage(interaction.user.id, requestedPage, action === "mine");
    const notice = action === "mine" && board.userRank === null ? "You are no longer on the leaderboard." : "";
    await interaction.editReply({ ...leaderboardView(board, interaction.user.id, notice), attachments: [] });
}

export default {
    devMode: false,
    data: new SlashCommandBuilder().setName("leaderboard").setDescription("View the global leaderboard.").toJSON(),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        await interaction.deferReply();
        const board = await getLeaderboardPage(interaction.user.id, 0);
        await interaction.editReply(leaderboardView(board, interaction.user.id));
    },
};
