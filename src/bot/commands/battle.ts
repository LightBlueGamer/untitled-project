import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { BattleError } from "../../game/companions/companionBattle.js";
import { BattleRequestError, getBattle, startBattle } from "../../game/companions/companionBattleStorage.js";
import { createDuelChallenge, MAX_DUEL_WAGER } from "../../game/companions/companionDuelStorage.js";
import { ensurePracticeBoard, publishDuelStatus, syncDiscordDuels } from "../companionDuels.js";

export default {
    devMode: false,
    data: new SlashCommandBuilder().setName("battle").setDescription("Battle with your companions.")
        .addSubcommand(command => command.setName("practice").setDescription("Start a practice battle against a computer opponent."))
        .addSubcommand(command => command.setName("challenge").setDescription("Challenge a player in this channel.")
            .addUserOption(option => option.setName("player").setDescription("Player to challenge").setRequired(true))
            .addIntegerOption(option => option.setName("bet").setDescription("Equal bet per player (default: free)")
                .setMinValue(0).setMaxValue(MAX_DUEL_WAGER)))
        .addSubcommand(command => command.setName("view").setDescription("View your active battle or pending challenges."))
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        const action = interaction.options.getSubcommand();
        const challenge = action === "challenge";
        if (!interaction.inGuild()) {
            await interaction.reply({ content: "Use /battle in a server channel so both players can see battle updates.", flags: [MessageFlags.Ephemeral] });
            return;
        }
        await interaction.deferReply(challenge || action === "practice" ? {} : { flags: [MessageFlags.Ephemeral] });
        let created = false;
        try {
            if (action === "practice") {
                const message = await interaction.editReply("Preparing the practice battle…");
                await startBattle(interaction.user.id, { channelId: interaction.channelId, messageId: message.id });
                void syncDiscordDuels(interaction.client).catch(error => console.error("Failed to synchronize Discord battles:", error));
                return;
            }
            if (action === "view") {
                const practice = await getBattle(interaction.user.id);
                if (practice) {
                    try {
                        const link = await ensurePracticeBoard(interaction, practice);
                        await interaction.editReply(`[Open the battle board](${link}).`);
                        void syncDiscordDuels(interaction.client).catch(error => console.error("Failed to synchronize Discord battles:", error));
                    } catch (error) {
                        console.error("Could not publish Discord practice updates:", error);
                        await interaction.editReply("Could not post a public battle board in this channel. Use /battle view to retry.");
                    }
                    return;
                }
                await publishDuelStatus(interaction);
                return;
            }
            const opponent = interaction.options.getUser("player", true);
            if (opponent.bot || opponent.id === interaction.user.id) throw new BattleRequestError("Choose another human player.", 400);
            const message = await interaction.editReply("Preparing the challenge…");
            const wager = interaction.options.getInteger("bet") ?? 0;
            await createDuelChallenge(interaction.user.id, opponent.id, wager, { channelId: interaction.channelId, messageId: message.id });
            created = true;
            await interaction.editReply({
                content: `<@${opponent.id}>, you have been challenged to a companion battle! Use the buttons below or visit the arena.`,
                allowedMentions: { users: [opponent.id] },
            });
            void syncDiscordDuels(interaction.client).catch(error => console.error("Failed to synchronize Discord battles:", error));
        } catch (error) {
            if (!(error instanceof BattleRequestError) && !(error instanceof BattleError)) console.error("Discord battle command failed:", error);
            await interaction.editReply(created ? "The challenge was created, but its message could not be updated. Use /battle view to check or cancel it." :
                error instanceof BattleRequestError || error instanceof BattleError
                ? error.message : "Could not complete the battle command. Use /battle view to check its current state.");
        }
    },
};
