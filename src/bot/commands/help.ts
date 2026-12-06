import { EmbedBuilder, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { websiteUrl } from "../website.js";

export default {
    devMode: false,
    data: new SlashCommandBuilder()
        .setName("help")
        .setDescription("Learn how to play and find the game guide.")
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction) {
        const embed = new EmbedBuilder()
            .setTitle("Prestigious Help")
            .setDescription(`Earn XP and money by chatting, spend skill points in your skill tree, catch companions, and prestige to gain powerful buffs.\n\n[Open the full game guide](${websiteUrl("/wiki")})`)
            .addFields(
                { name: "Progression", value: "`/profile` — view a profile. `/leaderboard` — browse the global rankings. `/server-level` — view server-specific levels and rankings. `/skills` — view and unlock available skills. `/prestige` — prestige when you meet the level requirement." },
                { name: "Companions", value: "Catch companions randomly in chat and use `/companion list`, `/companion equip`, and `/companion unequip` — manage your collection. Use `/team` to manage your team, `/battle practice` to fight a computer, or `/battle challenge` to battle another player." },
                { name: "Scavenging", value: "`/scavenge` to find items, `/tool equip` to use a tool, `/craft` to make equipment or upgrade your 10-slot pouch, `/use` to activate consumables, and `/sell` to free inventory space. Use `/compendium` to look up items and companions." },
                { name: "Lootboxes", value: "Find lootboxes from rewarded messages or prestige, and earn Vote Crates by voting. Use `/lootbox list`, `/lootbox open`, and `/lootbox boost` to manage them." },
                { name: "Trading", value: "Use `/trade invite` to trade with another player. Add assets with `/trade add`, then both players press Ready and Confirm. The same trade is available on the website." },
                { name: "Robbery", value: "`/rob` attempts to take money from another player's wallet. Money stored in your base vault is safe. See the guide for the amount, chance, and cooldowns." },
                { name: "Voting", value: "Vote on Top.gg for a temporary XP boost to chat, scavenging, and XP items, a chat cash boost, and a Vote Crate. Use `/vote` to see your streak and voting links; your profile shows streak rewards and milestones." },
            );
        await interaction.reply({ embeds: [embed] });
    },
};
