import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, SlashCommandBuilder,
    type ButtonInteraction, type ChatInputCommandInteraction,
} from "discord.js";

const steps = [
    {
        title: "Welcome: check your progress",
        description: "Your profile is the home for your level, money, skills, and collection.",
        fields: [
            { name: "Try this", value: "Run `/profile` to see your progress." },
            { name: "Your goal", value: "Earn XP and money as you chat, then spend skill points to shape your character." },
        ],
    },
    {
        title: "Earn rewards and grow",
        description: "Chat in your server to earn rewards. You can also explore the game directly.",
        fields: [
            { name: "Try these", value: "`/scavenge` to find items; `/skills` to spend skill points; `/leaderboard` to see rankings" },
            { name: "Tip", value: "Check `/profile` as you progress to see your level, balance, and available skill points." },
        ],
    },
    {
        title: "Collect companions",
        description: "Build a collection and assemble a team for battles.",
        fields: [
            { name: "Try these", value: "`/companion list` to browse your collection; `/team view` to check your team; `/battle practice` to try a battle" },
            { name: "Need more help?", value: "Use `/help` for a topic-by-topic guide. Run `/start` any time to restart this walkthrough." },
        ],
    },
];

export function createStartFlowEmbed(stepIndex = 0): EmbedBuilder {
    const step = steps[stepIndex];
    if (!step) throw new Error(`Unknown first-session guide step: ${stepIndex}`);
    return new EmbedBuilder()
        .setTitle(step.title)
        .setDescription(step.description)
        .addFields(step.fields)
        .setFooter({ text: `Step ${stepIndex + 1} of ${steps.length} - Run /start anytime to restart` });
}

export function createStartFlowComponents(ownerId: string, stepIndex = 0) {
    if (!steps[stepIndex]) throw new Error(`Unknown first-session guide step: ${stepIndex}`);
    return [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
                .setCustomId(`start:flow:${ownerId}:${Math.max(0, stepIndex - 1)}`)
                .setLabel("Previous")
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(stepIndex === 0),
            new ButtonBuilder()
                .setCustomId(`start:flow:${ownerId}:restart`)
                .setLabel("Restart")
                .setStyle(ButtonStyle.Secondary),
            new ButtonBuilder()
                .setCustomId(`start:flow:${ownerId}:${Math.min(steps.length - 1, stepIndex + 1)}`)
                .setLabel("Next")
                .setStyle(ButtonStyle.Primary)
                .setDisabled(stepIndex === steps.length - 1),
        ),
    ];
}

export async function handleStartFlowButton(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.customId.startsWith("start:flow:")) return;
    const [, , ownerId, stepText] = interaction.customId.split(":");
    const stepIndex = stepText === "restart" ? 0 : Number(stepText);
    if (!ownerId || !Number.isInteger(stepIndex) || !steps[stepIndex]) {
        await interaction.reply({
            content: "This guide is out of date. Run `/start` to open a fresh one.",
            flags: [MessageFlags.Ephemeral],
        });
        return;
    }
    if (interaction.user.id !== ownerId) {
        await interaction.reply({
            content: "Only the player who opened this guide can navigate it. Run `/start` to open your own.",
            flags: [MessageFlags.Ephemeral],
        });
        return;
    }
    await interaction.update({
        embeds: [createStartFlowEmbed(stepIndex)],
        components: createStartFlowComponents(ownerId, stepIndex),
    });
}

export default {
    devMode: false,
    data: new SlashCommandBuilder()
        .setName("start")
        .setDescription("Start or restart the guided first-session walkthrough.")
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction) {
        await interaction.reply({
            embeds: [createStartFlowEmbed()],
            components: createStartFlowComponents(interaction.user.id),
            flags: [MessageFlags.Ephemeral],
        });
    },
};
