import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { getVoteStatus } from "../../game/players/voteStorage.js";
import { currentVoteStreak } from "../../resources/votes.js";
import { websiteUrl } from "../website.js";

export default {
    devMode: false,
    data: new SlashCommandBuilder()
        .setName("vote")
        .setDescription("View your vote streak and where to vote.")
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction) {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        try {
            const streak = currentVoteStreak(await getVoteStatus(interaction.user.id));
            const vote = process.env.DISCORD_CLIENT_ID
                ? `\nVote on Top.gg: <https://top.gg/bot/${process.env.DISCORD_CLIENT_ID}/vote>` : "";
            await interaction.editReply(`**Current vote streak:** ${streak}${vote}\nStreak rewards and milestones: <${websiteUrl(`/profile?id=${encodeURIComponent(interaction.user.id)}`)}>`);
        } catch (error) {
            console.error("Vote command failed:", error);
            await interaction.editReply("Could not load your vote streak. Please try again.");
        }
    },
};
