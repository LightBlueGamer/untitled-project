import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, SlashCommandBuilder, escapeMarkdown, type ChatInputCommandInteraction } from "discord.js";
import Player from "../../classes/Player.js";
import { changeCompanionTeam, describeCompanionTeam, getIndividualCompanionTeam, teamCapacity } from "../../game/companions/teamStorage.js";
import { websiteUrl } from "../website.js";
import { companionImageEmbeds } from "../companionImages.js";

export default {
    devMode: false,
    data: new SlashCommandBuilder().setName("team").setDescription("View or manage a companion team.")
        .addSubcommand(command => command.setName("view").setDescription("View your team or another player's team.")
            .addUserOption(option => option.setName("user").setDescription("Player to view (defaults to you)")))
        .addSubcommand(command => command.setName("add").setDescription("Add an owned companion to your team.")
            .addStringOption(option => option.setName("companion").setDescription("Choose an available companion")
                .setRequired(true).setAutocomplete(true)))
        .addSubcommand(command => command.setName("remove").setDescription("Remove a companion from your team.")
            .addIntegerOption(option => option.setName("slot").setDescription("Team slot to remove")
                .setRequired(true).setMinValue(1).setMaxValue(teamCapacity)))
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        try {
            const action = interaction.options.getSubcommand();
            const target = action === "view" ? interaction.options.getUser("user") ?? interaction.user : interaction.user;
            const player = target.id === interaction.user.id
                ? await Player.get(target.id, interaction.client)
                : await Player.findById(target.id);
            if (!player) {
                await interaction.editReply("That player does not have a profile yet.");
                return;
            }
            if (action === "view") {
                const members = describeCompanionTeam(await getIndividualCompanionTeam(player.id));
                const lines = members.map(member => {
                    const stats = member.stats;
                    return `**${member.slot}. ${escapeMarkdown(member.name ?? `${member.key} (retired)`)}**${member.rarity ? ` · ${member.rarity}` : ""}` +
                        (stats ? `\nHP ${stats.HP} · DMG ${stats.DMG} · DEF ${stats.DEF} · SPD ${stats.SPD} · CRIT ${stats.CRIT}` : "");
                });
                const emptyHint = !members.length && target.id === interaction.user.id
                    ? player.companions.length
                        ? " Add a companion from your collection with `/team add`."
                        : " Chat in your server to encounter companions, then add one with `/team add`."
                    : "";
                const embed = new EmbedBuilder().setTitle(`${player.name}'s team`)
                    .setDescription(`${lines.join("\n\n") || `No companions on this team yet.${emptyHint}`}\n\nTeams are separate from equipped companions and do not grant equipment bonuses.`)
                    .setFooter({ text: `${members.length}/${teamCapacity} companions` });
                await interaction.editReply({
                    ...await companionImageEmbeds(embed, members.map(member => ({ key: member.key, name: member.name ?? member.key, gender: member.gender }))),
                    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
                        new ButtonBuilder().setLabel("View profile on website").setStyle(ButtonStyle.Link)
                            .setURL(websiteUrl(`/profile?id=${encodeURIComponent(player.id)}`)),
                    )],
                });
                return;
            }
            const result = await changeCompanionTeam(player.id, action === "add"
                ? { action, key: interaction.options.getString("companion", true) }
                : { action: "remove", slot: interaction.options.getInteger("slot", true) });
            const messages = {
                added: "Companion added to your team.",
                removed: "Companion removed from your team.",
                full: "Your team already has five companions.",
                unowned: "You do not own another available copy of that companion.",
                stale: "That team slot is empty or changed. View your team and try again.",
                missing: "Your player record no longer exists.",
                invalid: "That companion does not exist.",
            };
            await interaction.editReply(messages[result]);
        } catch (error) {
            console.error("Failed to manage companion team:", error);
            await interaction.editReply("Could not manage the companion team. Please try again.");
        }
    },
};
