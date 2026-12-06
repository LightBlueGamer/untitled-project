import { EmbedBuilder, MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { getCompanion } from "../../resources/companions.js";
import { Backpack, BackpackUpgrade, CraftableItem, describeConsumableBonus, describeExperienceConsumable, describeToolBonus, items, Tool } from "../../resources/items.js";
import { compendiumChoice, searchCompendium, selectedCompendiumEntry, type CompendiumEntry } from "../compendium.js";
import { companionImageEmbeds } from "../companionImages.js";
import { websiteUrl } from "../website.js";
import { getItemCirculation } from "../../game/items/itemStorage.js";
import { itemPrices } from "../../game/items/itemPricing.js";

function entryLink(entry: CompendiumEntry): string {
    return websiteUrl(`/${entry.kind === "companion" ? "companion" : "item"}?key=${encodeURIComponent(entry.key)}`);
}

export default {
    devMode: false,
    data: new SlashCommandBuilder().setName("compendium").setDescription("Look up a companion or item.")
        .addStringOption(option => option.setName("name").setDescription("Search for a companion or item")
            .setRequired(true).setAutocomplete(true))
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction) {
        await interaction.deferReply();
        const query = interaction.options.getString("name", true).trim();
        const selected = selectedCompendiumEntry(query);
        const matches = selected ? [selected] : query ? searchCompendium(query) : [];
        const exact = matches.filter(entry => entry.name.toLowerCase() === query.toLowerCase() || entry.key.toLowerCase() === query.toLowerCase());
        const candidates = exact.length ? exact : matches;
        if (!candidates.length) {
            await interaction.editReply("No companions or items found. Try another name.");
            return;
        }
        if (candidates.length > 1) {
            const lines = candidates.slice(0, 10).map(entry => `• [${compendiumChoice(entry).name}](${entryLink(entry)})`);
            await interaction.editReply(`Multiple matches found. Select one from autocomplete or use its website link:\n${lines.join("\n")}${candidates.length > 10 ? "\nRefine your search to see more." : ""}`);
            return;
        }
        const entry = candidates[0];
        const embed = new EmbedBuilder().setTitle(entry.name).setURL(entryLink(entry));
        if (entry.kind === "companion") {
            const companion = getCompanion(entry.key);
            if (!companion) throw new Error(`Unknown compendium companion: ${entry.key}`);
            const { HP, DMG, DEF, SPD, CRIT } = companion.stats;
            embed.setDescription(companion.description).addFields(
                { name: "Rarity", value: companion.rarity, inline: true },
                { name: "Stats", value: `HP ${HP} · DMG ${DMG} · DEF ${DEF} · SPD ${SPD} · CRIT ${CRIT}` },
            );
            await interaction.editReply(await companionImageEmbeds(embed, [entry]));
            return;
        }
        const item = items[entry.key];
        if (!item) throw new Error(`Unknown compendium item: ${entry.key}`);
        const price = itemPrices(await getItemCirculation()).get(entry.key)!;
        embed.setDescription(item.description).addFields(
            { name: "Rarity", value: item.rarity, inline: true },
            { name: "Category", value: item.category, inline: true },
            { name: "Sell price", value: `$${price.toLocaleString()}`, inline: true },
            { name: "Source", value: item instanceof Backpack ? "Starter" : item.canScavenge ? "Scavenging" : "Crafting", inline: true },
        );
        if (item instanceof Backpack || item instanceof BackpackUpgrade) {
            embed.addFields({ name: "Capacity", value: `${item.capacity} slots`, inline: true });
        }
        if (item instanceof Tool) embed.addFields({ name: "Tool bonus", value: describeToolBonus(item) });
        const effect = describeConsumableBonus(item);
        if (effect && item.consumableBonus) embed.addFields({ name: "Consumable effect", value: `${effect} for ${item.consumableBonus.durationMinutes} minutes.` });
        if (item.experienceConsumable) embed.addFields({ name: "Consumable effect", value: `${describeExperienceConsumable(item.experienceConsumable)}. Normal XP bonuses apply.` });
        if (item instanceof CraftableItem) {
            embed.addFields({ name: "Recipe", value: [...item.recipe].map(([ingredient, quantity]) => `${ingredient.name} ×${quantity}`).join("\n") || "None" });
        }
        await interaction.editReply({ embeds: [embed] });
    },
};
