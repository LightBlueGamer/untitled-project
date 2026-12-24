import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { robPlayer } from "../../game/economy/robStorage.js";
import { publicMentions } from "../playerName.js";
import { formatRemaining } from "./scavenge.js";

export default {
    devMode: false,
    data: new SlashCommandBuilder()
        .setName("rob")
        .setDescription("Attempt to rob another player's wallet.")
        .addUserOption(option => option.setName("user").setDescription("Player to rob").setRequired(true))
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        const target = interaction.options.getUser("user", true);
        if (target.bot) {
            await interaction.reply({ content: "You cannot rob a bot.", flags: MessageFlags.Ephemeral });
            return;
        }
        await interaction.deferReply();
        try {
            const result = await robPlayer(interaction.user.id, target.id);
            switch (result.status) {
                case "success": {
                    const mention = await publicMentions([interaction.user.id, target.id]);
                    await interaction.editReply({
                        content: `${mention(interaction.user.id)} robbed $${result.amount.toLocaleString()} from ${mention(target.id)}'s wallet.`,
                        allowedMentions: { parse: [] },
                    });
                    return;
                }
                case "failed":
                    await interaction.editReply("The robbery failed. No money was taken, but your one-hour cooldown has started. Use `/scavenge` while you wait.");
                    return;
                case "robber-cooldown":
                    await interaction.editReply(`You can try robbing again in ${formatRemaining(result.remainingMs)}. Use \`/scavenge\` while you wait.`);
                    return;
                case "target-protected":
                    await interaction.editReply(`That player is protected from robbery for ${formatRemaining(result.remainingMs)}. Try another player or use \`/scavenge\` while you wait.`);
                    return;
                case "self":
                    await interaction.editReply("You cannot rob yourself.");
                    return;
                case "missing-player":
                    await interaction.editReply("Both players need a profile before attempting a robbery.");
                    return;
                case "empty-target":
                    await interaction.editReply("That player has no money in their wallet to rob. Try another player with `/rob`.");
                    return;
                case "wallet-full":
                    await interaction.editReply("Your wallet cannot hold the robbery amount.");
                    return;
            }
        } catch (error) {
            console.error("Rob command failed:", error);
            await interaction.editReply("Could not confirm the robbery. Check your wallet before trying again.");
        }
    },
};
