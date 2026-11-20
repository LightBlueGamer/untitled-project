import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import Player from "../../classes/Player.js";
import { profileImage } from "../ledgerImages.js";
import { websiteUrl } from "../website.js";

export default {
    devMode: false,
    data: new SlashCommandBuilder()
        .setName("profile")
        .setDescription("View a player's profile and level progress.")
        .addUserOption(option => option.setName("user").setDescription("Player to view (defaults to you)"))
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        const target = interaction.options.getUser("user") ?? interaction.user;
        const player = target.id === interaction.user.id
            ? await Player.get(target.id, interaction.client)
            : await Player.findById(target.id);
        if (!player) {
            await interaction.editReply("That player does not have a profile yet.");
            return;
        }
        const description = `${player.name}: prestige ${player.prestigeLevel}, level ${player.level}, ` +
            `${player.experience} of ${player.xpForNextLevel(player.level)} XP, ` +
            `${player.skillPoints} skill points, balance $${player.balance}.`;
        await interaction.editReply({
            files: [{ attachment: profileImage(player), name: "profile.png", description: description.slice(0, 1024) }],
            components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
                new ButtonBuilder().setLabel("View profile on website").setStyle(ButtonStyle.Link)
                    .setURL(websiteUrl(`/leaderboard?id=${encodeURIComponent(player.id)}`)),
            )],
        });
    },
};
