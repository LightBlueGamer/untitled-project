import { MessageFlags, type ButtonInteraction, type StringSelectMenuInteraction } from "discord.js";
import { handleBaseComponent } from "./commands/base.js";
import { handleShopComponent } from "./commands/shop.js";
import { describeBotContext, reportBotError } from "./errorReporting.js";

export const isGameComponent = (customId: string): boolean => /^(?:base|shop):/.test(customId);

export async function handleGameComponent(interaction: ButtonInteraction | StringSelectMenuInteraction): Promise<void> {
    const shop = interaction.customId.startsWith("shop:");
    try {
        await (shop ? handleShopComponent(interaction) : handleBaseComponent(interaction));
    } catch (error) {
        reportBotError(describeBotContext("gameComponent", interaction), error);
        const content = `Something went wrong, but your last action may have gone through. Run \`/${shop ? "shop" : "base"}\` to check before trying again.`;
        if (interaction.deferred || interaction.replied) await interaction.editReply({ content, embeds: [], components: [] });
        else await interaction.reply({ content, flags: [MessageFlags.Ephemeral] });
    }
}
