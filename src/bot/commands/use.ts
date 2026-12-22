import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import Player from "../../classes/Player.js";
import { consumePlayerItem } from "../../game/items/itemStorage.js";
import { items } from "../../resources/items.js";

export default {
    devMode: false,
    data: new SlashCommandBuilder()
        .setName("use")
        .setDescription("Use a consumable item for a scavenging bonus or XP.")
        .addStringOption(option => option.setName("item").setDescription("Choose a consumable you own")
            .setRequired(true).setAutocomplete(true))
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction) {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        try {
            const player = await Player.get(interaction.user.id, interaction.client);
            const key = interaction.options.getString("item", true);
            const item = items[key];
            const result = await consumePlayerItem(player.id, key);
            if (result === "unowned") {
                await interaction.editReply("You do not have that item in your inventory. Use `/scavenge` to find items or `/compendium` to look one up.");
                return;
            }
            if (result === "not-consumable" || !item) {
                await interaction.editReply("That item cannot be used as a consumable.");
                return;
            }
            if (result.status === "xp") {
                const level = result.progression.didLevelUp
                    ? ` You reached level ${result.progression.currentLevel} and gained ${result.progression.skillPointsGained} skill point${result.progression.skillPointsGained === 1 ? "" : "s"}.` : "";
                await interaction.editReply(`Used **${item.name}**: gained ${result.experienceAwarded.toLocaleString("en-US")} XP.${level}`);
                return;
            }
            const duration = result.bonus.durationMinutes.toLocaleString("en-US", { maximumFractionDigits: 2 });
            const { type, multiplier } = result.bonus;
            const percent = ((type === "scavengeRarity" ? multiplier - 1 : multiplier) * 100)
                .toLocaleString("en-US", { maximumFractionDigits: 6 });
            const effect = type === "scavengeRarity"
                ? `${percent}% more Rare-or-higher weight`
                : `${percent}% chance of an extra item`;
            await interaction.editReply(`Used **${item.name}**: ${effect} for ${duration} minutes.`);
        } catch (error) {
            console.error("Use command failed:", error);
            await interaction.editReply("Could not use that item. Please try again.");
        }
    },
};
