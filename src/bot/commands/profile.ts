import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import Player from "../../classes/Player.js";
import { getApprovedProfileArt } from "../../game/players/profileCardArt.js";
import { getProfileBadges } from "../../game/players/profileBadges.js";
import { getCompanion } from "../../resources/companions.js";
import { profileImage, profileXpPercent } from "../ledgerImages.js";
import { profileCardCompanions } from "../profileCard.js";
import { websiteUrl } from "../website.js";

export default {
    devMode: false,
    data: new SlashCommandBuilder()
        .setName("profile")
        .setDescription("View a player's profile and level progress.")
        .addUserOption(option => option.setName("user").setDescription("Player to view (defaults to you)"))
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        await interaction.deferReply();
        const target = interaction.options.getUser("user") ?? interaction.user;
        const player = target.id === interaction.user.id
            ? await Player.get(target.id, interaction.client)
            : await Player.findById(target.id);
        if (!player) {
            await interaction.editReply("That player does not have a profile yet.");
            return;
        }
        const [companions, artwork, badges] = await Promise.all([
            profileCardCompanions(player),
            getApprovedProfileArt(player.id),
            getProfileBadges(player.id),
        ]);
        const companionNames = companions.map(companion => {
            const name = getCompanion(companion.key)?.name ?? companion.key;
            return companion.nickname ? `${companion.nickname} (${name})` : name;
        });
        const required = player.xpForNextLevel(player.level);
        const percentage = profileXpPercent(player.experience, required).toFixed(1);
        const description = `${player.name}: prestige ${player.prestigeLevel}, level ${player.level}, ` +
            `${player.experience} of ${required} XP (${percentage}%), balance $${player.balance}.` +
            (companionNames.length ? ` Equipped companions: ${companionNames.join(", ")}.` : "") +
            ([badges.developer && "Developer", badges.artist && "Artist",
                badges.moneyRank && `Money rank #${badges.moneyRank}`, badges.xpRank && `XP rank #${badges.xpRank}`]
                .filter(Boolean).map(label => ` ${label}.`).join(""));
        await interaction.editReply({
            files: [{ attachment: profileImage(player, companions, artwork, badges), name: "profile.gif", description: description.slice(0, 1024) }],
            components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
                new ButtonBuilder().setLabel("View profile on website").setStyle(ButtonStyle.Link)
                    .setURL(websiteUrl(`/profile?id=${encodeURIComponent(player.id)}`)),
            )],
        });
    },
};
