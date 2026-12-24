import { AttachmentBuilder, EmbedBuilder, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import Player from "../../classes/Player.js";
import { scavengeForPlayer, type ScavengeResult } from "../../game/items/itemStorage.js";
import { tools } from "../../resources/items.js";
import { announceLevelUp, levelUpMessage } from "../levelUp.js";
import { websiteUrl } from "../website.js";
import { playerMention } from "../playerName.js";

export function formatRemaining(milliseconds: number): string {
    const seconds = Math.ceil(milliseconds / 1000);
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;
    return minutes ? `${minutes} minute${minutes === 1 ? "" : "s"} and ${remainingSeconds} second${remainingSeconds === 1 ? "" : "s"}` :
        `${remainingSeconds} second${remainingSeconds === 1 ? "" : "s"}`;
}

export default {
    devMode: false,
    data: new SlashCommandBuilder()
        .setName("scavenge")
        .setDescription("Search for a useful item; scavenging skills can reduce the cooldown.")
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction) {
        await interaction.deferReply();
        let result: ScavengeResult;
        try {
            const player = await Player.get(interaction.user.id, interaction.client);
            result = await scavengeForPlayer(player.id);
        } catch (error) {
            console.error("Scavenge command failed:", error);
            await interaction.editReply("Could not complete your scavenging attempt. Please try again.");
            return;
        }
        if (result.status === "cooldown") {
            const readyAt = Math.ceil(new Date(result.nextScavengeAt).getTime() / 1000);
            await interaction.editReply(`You are still recovering from your last search. Try again <t:${readyAt}:R>. While you wait, check \`/profile\` or browse items with \`/compendium\`.`);
            return;
        }
        if (result.status === "full") {
            await interaction.editReply(`Your backpack is full (${result.used}/${result.capacity} slots). Sell items with \`/sell\` or use items to make space before scavenging.`);
            return;
        }
        try {
            const equipped = result.equippedTools.map(key => tools[key]?.name).filter(Boolean);
            const lines = result.finds.map(find => {
                const itemUrl = websiteUrl(`/item?key=${encodeURIComponent(find.key)}`);
                const value = find.autoSale?.status === "sold" ? find.autoSale.proceeds / find.quantity : find.price;
                const sale = find.autoSale?.status === "sold" ? ` · Auto-sold for $${find.autoSale.proceeds.toLocaleString()}`
                    : find.autoSale?.status === "protected" ? " · Auto-sell skipped: protected"
                    : find.autoSale?.status === "protection-unavailable" ? " · Auto-sell skipped: pinned recipe unavailable" : "";
                return `${find.pinnedIngredient ? "⭐ " : ""}[${find.item.name}](${itemUrl}) ×${find.quantity} (${find.item.rarity} ${find.item.category}) · $${value.toLocaleString()} each · 1/${Math.round(find.odds).toLocaleString()} per roll${sale}`;
            });
            const description = `${playerMention(result.progression.player.name, String(interaction.user), result.progression.player.anonymous)} found:\n${lines.join("\n")}${result.finds.some(find => find.pinnedIngredient) ? "\n⭐ Needed for a pinned recipe." : ""}`;
            const embed = new EmbedBuilder()
                .setTitle("Scavenging results")
                .setDescription(description.length <= 4096 ? description : `${playerMention(result.progression.player.name, String(interaction.user), result.progression.player.anonymous)} found ${result.finds.reduce((sum, find) => sum + find.quantity, 0)} items. See the attached results.`)
                .addFields(
                    { name: "Experience earned", value: `${result.experienceAwarded.toLocaleString()} XP`, inline: true },
                );
            if (equipped.length) embed.addFields({ name: "Tools used", value: equipped.join(", ") });
            const files = description.length > 4096
                ? [new AttachmentBuilder(Buffer.from(description, "utf8"), { name: "scavenging-results.txt" })] : [];
            await interaction.editReply({ embeds: [embed], files });
        } catch (error) {
            console.error("Failed to display saved scavenging result:", error);
            await interaction.editReply("Your scavenging rewards were saved, but the result could not be displayed.");
        }
        if (result.progression.didLevelUp) {
            try {
                await announceLevelUp(interaction.guild, levelUpMessage(String(interaction.user), result.progression), async content => {
                    const announcement = await interaction.followUp(content);
                    return () => interaction.webhook.deleteMessage(announcement.id);
                });
            } catch (error) {
                console.error("Failed to announce scavenging level-up:", error);
            }
        }
    },
};
