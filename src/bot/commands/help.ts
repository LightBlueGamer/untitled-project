import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, SlashCommandBuilder,
    StringSelectMenuBuilder, type ChatInputCommandInteraction, type StringSelectMenuInteraction,
} from "discord.js";
import { websiteUrl } from "../website.js";

interface HelpTopic {
    value: string;
    label: string;
    optionDescription: string;
    title: string;
    description: string;
    fields: { name: string; value: string }[];
}

const topics: HelpTopic[] = [
    {
        value: "overview",
        label: "Getting started",
        optionDescription: "Your first steps in Prestigious",
        title: "Welcome to Prestigious",
        description: "Choose a topic from the menu to learn about a part of the game.",
        fields: [
            { name: "1. Check your progress", value: "Use `/profile` to see your level, money, skills, and collection." },
            { name: "2. Earn rewards", value: "Chat in your server to earn rewards, or try `/scavenge` to find items." },
            { name: "3. Build your team", value: "Use `/companion list` to see your companions and `/team view` to see your battle team." },
        ],
    },
    {
        value: "progression",
        label: "Progression",
        optionDescription: "XP, skills, prestige, and rankings",
        title: "Progression",
        description: "Grow your character through conversation and activities.",
        fields: [
            { name: "Useful commands", value: "`/profile` · `/skills` · `/prestige` · `/leaderboard` · `/server-level`" },
            { name: "How it works", value: "Earn XP and money as you chat. Spend skill points to specialize, and prestige when you meet the level requirement for lasting bonuses." },
        ],
    },
    {
        value: "companions",
        label: "Companions",
        optionDescription: "Collect, equip, and battle with companions",
        title: "Companions",
        description: "Wild companions can appear as your community chats. Build a collection and choose a team.",
        fields: [
            { name: "Collection and team", value: "`/companion list` · `/companion equip` · `/companion unequip` · `/team view` · `/team add` · `/team remove`" },
            { name: "Battles", value: "Use `/battle practice` to train against a computer opponent, or `/battle challenge` to challenge another player." },
            { name: "Good to know", value: "Your battle team is separate from equipped companions; only equipped companions grant their bonuses." },
        ],
    },
    {
        value: "items",
        label: "Items",
        optionDescription: "Scavenge, craft, use, buy, and sell items",
        title: "Items and scavenging",
        description: "Find materials, craft tools, and manage your inventory.",
        fields: [
            { name: "Useful commands", value: "`/scavenge` · `/tool equip` · `/craft` · `/use` · `/sell` · `/shop` · `/compendium`" },
            { name: "Tip", value: "Crafting and selling can help make room in your inventory. `/shop` sells a rotating stock shared by all players. The compendium explains items and companions." },
        ],
    },
    {
        value: "lootboxes",
        label: "Lootboxes",
        optionDescription: "View and open your lootboxes",
        title: "Lootboxes",
        description: "Lootboxes can come from rewarded messages, prestige, and voting.",
        fields: [
            { name: "Useful commands", value: "`/lootbox list` · `/lootbox open` · `/lootbox boost`" },
            { name: "Tip", value: "Check `/lootbox list` to see what you have before opening one." },
        ],
    },
    {
        value: "trading",
        label: "Trading",
        optionDescription: "Make a safe trade with another player",
        title: "Trading",
        description: "Invite another player, build both offers, and confirm the trade together.",
        fields: [
            { name: "Useful commands", value: "`/trade invite` · `/trade add` · `/trade remove` · `/trade list`" },
            { name: "Confirm safely", value: "Both players must mark the trade ready and confirm it. Changing an offer resets both players' ready and confirmation states." },
        ],
    },
    {
        value: "auctions",
        label: "Auctions",
        optionDescription: "Browse listings and follow your bids",
        title: "Auctions",
        description: "Buy and sell items, companions, lootboxes, and boosts in the Auction House.",
        fields: [
            { name: "Useful commands", value: "`/auction browse` · `/auction mine`" },
            { name: "Bidding and selling", value: "Open a listing on the website to bid, or visit the Store to sell and claim." },
        ],
    },
    {
        value: "base",
        label: "Base",
        optionDescription: "Check eggs, crops, and buildings",
        title: "Base",
        description: "Store money, items, and companions, breed companions, and grow feed.",
        fields: [
            { name: "Command", value: "`/base` shows your timers and storage, and lets you harvest crops and plant seeds. Only you can see the reply." },
            { name: "Managing your base", value: "Build, breed, and move things in the Base tab of your profile on the website." },
        ],
    },
    {
        value: "robbery",
        label: "Robbery",
        optionDescription: "Learn how `/rob` works",
        title: "Robbery",
        description: "`/rob` attempts to take money from another player's wallet.",
        fields: [
            { name: "Command", value: "`/rob`" },
            { name: "Keep money safe", value: "Money stored in your base vault is safe from robbery." },
            { name: "Details", value: "The game guide explains robbery chances, amounts, and cooldowns." },
        ],
    },
    {
        value: "voting",
        label: "Voting",
        optionDescription: "Vote rewards, streaks, and milestones",
        title: "Voting",
        description: "Voting gives temporary boosts and helps support the bot.",
        fields: [
            { name: "Useful command", value: "`/vote` shows your streak, rewards, and voting links." },
            { name: "Rewards", value: "Voting can grant temporary XP and chat cash boosts, plus Vote Crates and streak milestones." },
        ],
    },
];

export function createHelpEmbed(topicValue = "overview"): EmbedBuilder {
    const topic = topics.find(entry => entry.value === topicValue);
    if (!topic) throw new Error(`Unknown help topic: ${topicValue}`);
    return new EmbedBuilder()
        .setTitle(topic.title)
        .setDescription(topic.description)
        .addFields(topic.fields)
        .setFooter({ text: "Choose another topic below, or open the full game guide." });
}

export function createHelpComponents() {
    const menu = new StringSelectMenuBuilder()
        .setCustomId("help:topic")
        .setPlaceholder("Choose a help topic")
        .addOptions(topics.map(topic => ({
            label: topic.label,
            description: topic.optionDescription,
            value: topic.value,
        })));
    return [
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu),
        new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
                .setLabel("Open full game guide")
                .setStyle(ButtonStyle.Link)
                .setURL(websiteUrl("/wiki")),
        ),
    ];
}

export async function handleHelpTopic(interaction: StringSelectMenuInteraction): Promise<void> {
    if (interaction.customId !== "help:topic") return;
    const topicValue = interaction.values[0];
    if (!topicValue || !topics.some(topic => topic.value === topicValue)) {
        await interaction.reply({
            content: "That help topic is no longer available. Run `/help` to open a fresh guide.",
            flags: [MessageFlags.Ephemeral],
        });
        return;
    }
    await interaction.update({
        embeds: [createHelpEmbed(topicValue)],
        components: createHelpComponents(),
    });
}

export default {
    devMode: false,
    data: new SlashCommandBuilder()
        .setName("help")
        .setDescription("Learn how to play and find the game guide.")
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction) {
        await interaction.reply({
            embeds: [createHelpEmbed()],
            components: createHelpComponents(),
        });
    },
};
