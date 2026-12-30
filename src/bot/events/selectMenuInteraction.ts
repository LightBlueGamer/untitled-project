import type { StringSelectMenuInteraction } from "discord.js";
import { handleGameComponent } from "../gameComponents.js";

export default {
    name: "selectMenuInteraction",
    once: false,
    async execute(interaction: StringSelectMenuInteraction): Promise<void> {
        await handleGameComponent(interaction);
    },
};
