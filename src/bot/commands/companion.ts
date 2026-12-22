import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SlashCommandBuilder,
    type ButtonInteraction, type ChatInputCommandInteraction,
} from "discord.js";
import Player from "../../classes/Player.js";
import { equipCompanion, unequipCompanion } from "../../game/companions/companionStorage.js";
import { getProfileCompanionInstances } from "../../game/companions/companionInstances.js";
import { companionPotentialStats, getCompanion } from "../../resources/companions.js";
import { replacementPrompt } from "../equipmentInteractions.js";
import { companionImageFiles } from "../companionImages.js";
import { companionCardsFiles, type CompanionCard } from "../companionCards.js";

const pageSize = 5;

export async function companionList(player: Player, requestedPage: number) {
    const inventory = player.companions;
    const pages = Math.max(1, Math.ceil(inventory.length / pageSize));
    const page = Math.max(0, Math.min(requestedPage, pages - 1));
    const entries = inventory.slice(page * pageSize, (page + 1) * pageSize);
    const cards: CompanionCard[] = entries.map(({ key, quantity }) => {
        const companion = getCompanion(key);
        if (!companion) return { key, title: `${key} ×${quantity}`, description: "Details unavailable for this retired companion." };
        const { HP, DMG, DEF, SPD, CRIT } = companion.stats;
        const equipped = player.equippedCompanions.includes(key) ? " · Equipped" : "";
        return {
            key, title: `${companion.name} ×${quantity}`, meta: `${companion.rarity}${equipped}`,
            stats: `HP ${HP} · DMG ${DMG} · DEF ${DEF} · SPD ${SPD} · CRIT ${CRIT}`, description: companion.description,
        };
    });
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`companion_list:${player.id}:${Math.max(0, page - 1)}:previous`)
            .setLabel("Previous").setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
        new ButtonBuilder().setCustomId(`companion_list:${player.id}:${Math.min(pages - 1, page + 1)}:next`)
            .setLabel("Next").setStyle(ButtonStyle.Secondary).setDisabled(page === pages - 1),
    );
    const footer = `Page ${page + 1} of ${pages} · ${player.equippedCompanions.length}/${player.companionSlots} equipped`;
    return {
        content: cards.length
            ? footer
            : "You have no companions yet. Wild companions can appear while your server chats. Run `/start` for a quick introduction.",
        embeds: [], files: await companionCardsFiles(cards), attachments: [], components: [row],
    };
}

export function companionInstanceLabel(copy: { id: string; key: string; gender: string; nickname?: string | null; pregnant: boolean }) {
    const name = copy.nickname ?? getCompanion(copy.key)?.name ?? `${copy.key} (retired)`;
    return `${name} #${copy.id} · ${copy.gender === "F" ? "Female" : "Male"}${copy.pregnant ? " · Pregnant" : ""}`;
}

export async function companionView(playerId: string, id: string) {
    const copy = (await getProfileCompanionInstances(playerId, true)).find(entry => entry.id === id);
    if (!copy) return { content: "You do not own that companion." };
    const companion = getCompanion(copy.key);
    const name = copy.nickname ?? companion?.name ?? `${copy.key} (retired)`;
    const stats = companion ? companionPotentialStats(companion.stats, copy.potential) : undefined;
    const meta = [copy.gender === "F" ? "Female" : "Male", copy.pregnant ? "Pregnant" : null, companion?.rarity,
        copy.equipped ? "Equipped" : null, copy.teamSlot ? `Team slot ${copy.teamSlot}` : null, copy.inBase ? "In base" : null]
        .filter(Boolean).join(" · ");
    const card: CompanionCard = {
        key: copy.key, gender: copy.gender, pregnant: copy.pregnant, title: `${name} #${copy.id}`, meta,
        stats: stats ? `HP ${stats.HP} · DMG ${stats.DMG} · DEF ${stats.DEF} · SPD ${stats.SPD} · CRIT ${stats.CRIT}` : undefined,
        description: companion?.description ?? "Details unavailable for this retired companion.",
    };
    return { content: "", embeds: [], files: await companionCardsFiles([card]), components: [] };
}

export async function handleCompanionListButton(interaction: ButtonInteraction): Promise<void> {
    const match = /^companion_list:(\d+):(\d+)(?::(?:previous|next))?$/.exec(interaction.customId);
    if (!match || match[1] !== interaction.user.id) {
        await interaction.reply({ content: "This companion list is not yours.", flags: [MessageFlags.Ephemeral] });
        return;
    }
    const player = await Player.findById(interaction.user.id);
    if (!player) {
        await interaction.reply({ content: "Your player record no longer exists.", flags: [MessageFlags.Ephemeral] });
        return;
    }
    await interaction.deferUpdate();
    await interaction.editReply(await companionList(player, Number(match[2])));
}

export default {
    devMode: false,
    data: new SlashCommandBuilder().setName("companion").setDescription("Manage your companions.")
        .addSubcommand(command => command.setName("list").setDescription("View your owned companions."))
        .addSubcommand(command => command.setName("view").setDescription("View one of your companions, including its gender and pregnancy artwork.")
            .addStringOption(option => option.setName("companion").setDescription("Search your companions by name or number")
                .setRequired(true).setAutocomplete(true)))
        .addSubcommand(command => command.setName("equip").setDescription("Equip an owned companion.")
            .addStringOption(option => option.setName("companion").setDescription("Choose a companion")
                .setRequired(true).setAutocomplete(true)))
        .addSubcommand(command => command.setName("unequip").setDescription("Unequip a companion.")
            .addStringOption(option => option.setName("companion").setDescription("Choose an equipped companion")
                .setRequired(true).setAutocomplete(true)))
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction) {
        const subcommand = interaction.options.getSubcommand();
        const isPublic = subcommand === "list" || subcommand === "view";
        await interaction.deferReply(isPublic ? {} : { flags: [MessageFlags.Ephemeral] });
        try {
            if (subcommand === "list") {
                const player = await Player.get(interaction.user.id, interaction.client);
                await interaction.editReply(await companionList(player, 0));
                return;
            }
            if (subcommand === "view") {
                await interaction.editReply(await companionView(interaction.user.id, interaction.options.getString("companion", true)));
                return;
            }
            const key = interaction.options.getString("companion", true);
            const companion = getCompanion(key);
            if (!companion) {
                await interaction.editReply({ content: "That companion does not exist." });
                return;
            }
            await Player.get(interaction.user.id, interaction.client);
            const result = subcommand === "unequip"
                ? await unequipCompanion(interaction.user.id, key)
                : await equipCompanion(interaction.user.id, key);
            if (result === "full") {
                await interaction.editReply(await replacementPrompt("companion", interaction.user.id, key));
                return;
            }
            const messages = {
                equipped: `Equipped ${companion.name}! ${companion.description}`,
                unowned: "You do not own that companion.",
                "already-equipped": "That companion is already equipped.",
                stale: "Your equipment changed. Please try again.",
                unequipped: `Unequipped ${companion.name}.`,
                "not-equipped": "That companion is not equipped.",
            };
            const files = result === "equipped" || result === "unequipped" ? await companionImageFiles(key) : [];
            await interaction.editReply({ content: messages[result], ...(files.length ? { files } : {}) });
        } catch (error) {
            console.error("Failed to manage companions:", error);
            await interaction.editReply({ content: "Could not manage your companions. Please try again." });
        }
    },
};
