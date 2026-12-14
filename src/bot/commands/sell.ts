import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import Player from "../../classes/Player.js";
import { sellPlayerItem } from "../../game/items/itemStorage.js";
import { items } from "../../resources/items.js";

export default {
    devMode: false,
    data: new SlashCommandBuilder()
        .setName("sell")
        .setDescription("Sell items from your inventory for their listed price.")
        .addStringOption(option => option.setName("item").setDescription("Item to sell").setRequired(true).setAutocomplete(true))
        .addIntegerOption(option => option.setName("quantity").setDescription("Number to sell (default 1)").setMinValue(1))
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction) {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        try {
            const player = await Player.get(interaction.user.id, interaction.client);
            const itemKey = interaction.options.getString("item", true);
            const amount = interaction.options.getInteger("quantity") ?? 1;
            let result = await sellPlayerItem(player.id, itemKey, amount);
            if (result.status === "confirmation-required") {
                const item = Object.hasOwn(items, itemKey) ? items[itemKey] : undefined;
                const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
                    new ButtonBuilder().setCustomId("sell:confirm").setLabel("Confirm sale").setStyle(ButtonStyle.Danger),
                    new ButtonBuilder().setCustomId("sell:cancel").setLabel("Cancel").setStyle(ButtonStyle.Secondary),
                );
                await interaction.editReply({
                    content: `Confirm selling ${amount} × **${item?.name ?? itemKey}**? Equipped tools cannot be sold.`,
                    components: [row],
                });
                let confirmation;
                try {
                    confirmation = await (await interaction.fetchReply()).awaitMessageComponent({
                        filter: component => component.user.id === interaction.user.id,
                        time: 30_000,
                    });
                } catch (error) {
                    if (error instanceof Error && "code" in error && error.code === "InteractionCollectorError") {
                        await interaction.editReply({ content: "Tool sale confirmation expired. Nothing was sold.", components: [] });
                        return;
                    }
                    throw error;
                }
                await confirmation.deferUpdate();
                if (confirmation.customId !== "sell:confirm") {
                    await interaction.editReply({ content: "Tool sale cancelled. Nothing was sold.", components: [] });
                    return;
                }
                result = await sellPlayerItem(player.id, itemKey, amount, undefined, true);
            }
            if (result.status === "invalid") {
                await interaction.editReply("Choose a sellable item and a positive quantity.");
            } else if (result.status === "confirmation-required") {
                await interaction.editReply("Confirm the sale of this tool before selling it.");
            } else if (result.status === "equipped") {
                await interaction.editReply("Unequip this tool before selling it.");
            } else if (result.status === "unowned") {
                await interaction.editReply(`You do not have enough of that item (you own ${result.owned}).`);
            } else if (result.status === "protected") {
                await interaction.editReply("That item is protected by your sale settings or because it is an ingredient in a pinned recipe. Change this in your profile settings.");
            } else if (result.status === "price-changed") {
                await interaction.editReply("That item price changed. Check its current value and try again.");
            } else if (result.status === "protection-unavailable") {
                await interaction.editReply("A pinned recipe is no longer available. Unpin it or disable ingredient protection in your profile before selling.");
            } else {
                await interaction.editReply(`Sold ${result.amount} × **${result.item.name}** for $${result.proceeds.toLocaleString()}.${result.unequipped ? " Your tool was unequipped." : ""}`);
            }
        } catch (error) {
            console.error("Sell command failed:", error);
            await interaction.editReply("Could not sell that item. Please try again.");
        }
    },
};
