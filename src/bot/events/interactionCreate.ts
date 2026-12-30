import { InteractionType, type BaseInteraction } from "discord.js";
import Player from "../../classes/Player.js";
import { isGameComponent } from "../gameComponents.js";

export default {
    name: "interactionCreate",
    once: false,
    async execute(interaction: BaseInteraction) {
        const { user, client } = interaction;
        if (user.bot) return;

        const skipPlayerInitialization =
            ((interaction.isChatInputCommand() || interaction.isAutocomplete()) && ["companion", "compendium", "team", "trade", "debug", "skills", "profile", "leaderboard", "server-level", "start"].includes(interaction.commandName)) ||
            (interaction.isStringSelectMenu() && interaction.customId === "help:topic") ||
            (interaction.isButton() && (interaction.customId.startsWith("start:flow:") || interaction.customId.startsWith("trade:") || interaction.customId.startsWith("practice:") || interaction.customId.startsWith("duel:") || interaction.customId.startsWith("companion_list:") || interaction.customId.startsWith("companion_catch:") || interaction.customId.startsWith("skills:") || interaction.customId.startsWith("leaderboard:") || interaction.customId.startsWith("equip_replace:")));
        if (!skipPlayerInitialization) await Player.get(user.id, client);

        if (interaction.isChatInputCommand()) {
            return interaction.client.emit(
                "chatInputCommandInteraction",
                interaction
            );
        }
        if (interaction.isAutocomplete())
            return interaction.client.emit(
                "autoCompleteInteraction",
                interaction
            );

        if (interaction.isContextMenuCommand())
            return interaction.client.emit(
                "contextMenuCommandInteraction",
                interaction
            );

        if (interaction.type === InteractionType.ModalSubmit)
            return interaction.client.emit("modalSubmit", interaction);

        if (interaction.isButton()) 
            return interaction.client.emit("buttonInteraction", interaction);
        if (interaction.isStringSelectMenu() && interaction.customId === "help:topic")
            return interaction.client.emit("helpSelectMenuInteraction", interaction);
        if (interaction.isStringSelectMenu() && isGameComponent(interaction.customId))
            return interaction.client.emit("selectMenuInteraction", interaction);
    },
};