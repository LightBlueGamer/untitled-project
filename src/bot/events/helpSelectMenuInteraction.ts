import { MessageFlags, type StringSelectMenuInteraction } from "discord.js";
import { handleHelpTopic } from "../commands/help.js";
import { reportBotError } from "../errorReporting.js";

export default {
    name: "helpSelectMenuInteraction",
    once: false,
    async execute(interaction: StringSelectMenuInteraction): Promise<void> {
        try {
            await handleHelpTopic(interaction);
        } catch (error) {
            reportBotError("Help menu", error);
            const message = {
                content: "Could not load that help section. Run `/help` to try again.",
                flags: MessageFlags.Ephemeral,
            } as const;
            if (interaction.deferred || interaction.replied) await interaction.followUp(message);
            else await interaction.reply(message);
        }
    },
};
