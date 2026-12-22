import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import Player from "../../classes/Player.js";
import { getLootboxInventory, openLootbox, useLootboxBoost } from "../../game/items/lootboxStorage.js";
import { getCompanion } from "../../resources/companions.js";
import { items } from "../../resources/items.js";
import { describeLootboxBoost } from "../../resources/lootboxes.js";
import { websiteUrl } from "../website.js";
import { debugLog } from "../../web/debugSettings.js";
import { companionImageFiles } from "../companionImages.js";

export default {
    devMode: false,
    data: new SlashCommandBuilder()
        .setName("lootbox")
        .setDescription("View and open lootboxes or use their boosts.")
        .addSubcommand(sub => sub.setName("list").setDescription("View your lootboxes and boosts"))
        .addSubcommand(sub => sub.setName("open").setDescription("Open a lootbox")
            .addStringOption(option => option.setName("box").setDescription("Lootbox to open").setRequired(true).setAutocomplete(true)))
        .addSubcommand(sub => sub.setName("boost").setDescription("Activate a lootbox boost")
            .addStringOption(option => option.setName("boost").setDescription("Boost to use").setRequired(true).setAutocomplete(true)))
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction) {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        try {
            const player = await Player.get(interaction.user.id, interaction.client);
            const action = interaction.options.getSubcommand();
            if (action === "list") {
                const { boxes, boosts } = await getLootboxInventory(player.id);
                const boxLines = boxes.slice(0, 15).map(box =>
                    `${box.kind === "vote" ? "Vote Crate" : `#${box.id}: ${box.rarity}`}${box.pending_reward ? " (item waiting for space)" : ""}`);
                const boostLines = boosts.slice(0, 10).map(boost =>
                    `#${boost.id}: ${describeLootboxBoost(boost.bonus_type)} ×${boost.multiplier.toFixed(2)} for ${boost.duration_minutes} min`);
                const emptyHint = boxes.length || boosts.length
                    ? ""
                    : "\n\nLootboxes can come from rewarded messages, prestige, and voting. Run `/vote` to check voting rewards.";
                await interaction.editReply(`**Lootboxes (${boxes.length})**\n${boxLines.join("\n") || "None"}${boxes.length > 15 ? "\nMore available in open autocomplete." : ""}\n\n**Boosts (${boosts.length})**\n${boostLines.join("\n") || "None"}${boosts.length > 10 ? "\nMore available in boost autocomplete." : ""}${emptyHint}`);
            } else if (action === "open") {
                const boxId = interaction.options.getString("box", true);
                const result = await openLootbox(player.id, boxId);
                if (result.status !== "missing") {
                    const reward = result.reward;
                    const description = reward.type === "item"
                        ? `item ${items[reward.key].name} (${reward.key}, ${items[reward.key].rarity})`
                        : reward.type === "companion"
                            ? `companion ${getCompanion(reward.key)?.name ?? reward.key} (${reward.key}, ${getCompanion(reward.key)?.rarity ?? "unknown"})`
                            : `boost ${describeLootboxBoost(reward.bonus)} x${reward.multiplier.toFixed(2)} for ${reward.durationMinutes} minutes`;
                    debugLog("lootboxes", interaction.channelId,
                        `${result.kind === "vote" ? "Vote Crate" : `${result.rarity} lootbox`} #${boxId}: ${description}; ${result.status === "full" ? "reward saved, backpack full" : "reward awarded"}${result.previouslyPending ? " (previously saved reward)" : ""}`,
                        { userId: interaction.user.id, username: interaction.user.username, guild: interaction.guild?.name,
                            channel: interaction.channel && "name" in interaction.channel ? interaction.channel.name ?? undefined : undefined });
                }
                if (result.status === "missing") {
                    await interaction.editReply("You do not own that lootbox.");
                } else if (result.status === "full") {
                    await interaction.editReply(`Your backpack is full. This ${result.kind === "vote" ? "Vote Crate" : "box"}'s item reward is saved; free a slot with \`/sell\` or \`/use\`, then open it again.`);
                } else {
                    const reward = result.reward;
                    if (reward.type === "item") {
                        await interaction.editReply(`You found **${items[reward.key].name}**! ${websiteUrl(`/item?key=${encodeURIComponent(reward.key)}`)}`);
                    } else if (reward.type === "companion") {
                        const companion = getCompanion(reward.key);
                        if (!companion) throw new Error(`Unknown lootbox companion reward ${reward.key}`);
                        const content = `You found **${companion.name}**! ${websiteUrl(`/companion?key=${encodeURIComponent(reward.key)}`)}`;
                        const files = await companionImageFiles(reward.key, result.companionGender);
                        await interaction.editReply(files.length ? { content, files } : content);
                    } else {
                        await interaction.editReply(`You found a boost: **${describeLootboxBoost(reward.bonus)} ×${reward.multiplier.toFixed(2)}** for ${reward.durationMinutes} minutes. Activate it with \`/lootbox boost\`.`);
                    }
                }
            } else if (action === "boost") {
                const boost = await useLootboxBoost(player.id, interaction.options.getString("boost", true));
                await interaction.editReply(boost
                    ? `Activated **${describeLootboxBoost(boost.bonus_type)} ×${boost.multiplier.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}** for ${boost.duration_minutes.toLocaleString("en-US", { maximumFractionDigits: 2 })} minutes.`
                    : "You do not own that boost.");
            }
        } catch (error) {
            console.error("Lootbox command failed:", error);
            await interaction.editReply("Could not manage your lootboxes. Please try again.");
        }
    },
};
