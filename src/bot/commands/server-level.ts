import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { evaluateGuildFormula } from "../../game/guilds/guildFormula.js";
import { getGuildLevelLeaderboard, getGuildLevelPlayer, getGuildLevelSettings } from "../../game/guilds/guildLevelStorage.js";
import { publicMentions } from "../playerName.js";

export default {
    devMode: false,
    data: new SlashCommandBuilder()
        .setName("server-level")
        .setDescription("View this server's separate leveling progress.")
        .addSubcommand(command => command.setName("profile").setDescription("View a member's server level.")
            .addUserOption(option => option.setName("user").setDescription("Member to view")))
        .addSubcommand(command => command.setName("leaderboard").setDescription("View the server's top members."))
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        if (!interaction.guildId) {
            await interaction.reply({ content: "Use this command in a server.", flags: [MessageFlags.Ephemeral] });
            return;
        }
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        const settings = await getGuildLevelSettings(interaction.guildId);
        if (!settings.enabled) {
            await interaction.editReply("Server leveling is not enabled here.");
            return;
        }
        if (interaction.options.getSubcommand() === "profile") {
            const user = interaction.options.getUser("user") ?? interaction.user;
            const player = await getGuildLevelPlayer(interaction.guildId, user.id);
            if (!player) {
                await interaction.editReply("That member has not earned server XP yet.");
                return;
            }
            const required = evaluateGuildFormula(settings.levelFormula, { level: player.level, prestige: player.prestige, baseXp: 0 }, "level");
            const mention = await publicMentions([player.userId]);
            await interaction.editReply({
                content: `${mention(player.userId)}: server prestige ${player.prestige}, level ${player.level}, ${player.experience.toLocaleString()} / ${required.toLocaleString()} XP.`,
                allowedMentions: { parse: [] },
            });
            return;
        }
        const players = await getGuildLevelLeaderboard(interaction.guildId);
        const mention = await publicMentions(players.map(player => player.userId));
        await interaction.editReply({
            content: players.length ? `Server leaderboard:\n${players.map((player, index) =>
                `${index + 1}. ${mention(player.userId)} — prestige ${player.prestige}, level ${player.level}, ${player.experience.toLocaleString()} XP`).join("\n")}`
                : "No one has earned server XP yet.",
            allowedMentions: { parse: [] },
        });
    },
};
