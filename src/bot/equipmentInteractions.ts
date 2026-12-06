import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, type ButtonInteraction } from "discord.js";
import Player from "../classes/Player.js";
import { equipCompanion } from "../game/companions/companionStorage.js";
import { equipPlayerTool, getPlayerScavengeState } from "../game/items/itemStorage.js";
import { getCompanion } from "../resources/companions.js";
import { tools } from "../resources/items.js";

type EquipmentKind = "companion" | "tool";

function equipmentName(kind: EquipmentKind, key: string): string | undefined {
    return kind === "companion" ? getCompanion(key)?.name : tools[key]?.name;
}

export async function replacementPrompt(kind: EquipmentKind, userId: string, key: string) {
    const player = await Player.findById(userId);
    if (!player) return { content: "Your player record no longer exists.", components: [] };
    const equipped = kind === "companion"
        ? player.equippedCompanions
        : (await getPlayerScavengeState(userId)).equippedTools;
    const slots = kind === "companion" ? player.companionSlots : player.toolSlots;
    if (equipped.length !== slots) {
        return { content: "Your equipment changed. Check your slots and try again.", components: [] };
    }
    const name = equipmentName(kind, key);
    if (!name) throw new Error(`Unknown ${kind}: ${key}`);
    const prefix = `equip_replace:${kind === "companion" ? "c" : "t"}:${userId}:${key}:`;
    const buttons = equipped.map(old => {
        if (!/^[a-z0-9_~]+$/.test(old) || prefix.length + old.length > 100) {
            throw new Error(`Cannot display replacement for equipment key: ${old}`);
        }
        return new ButtonBuilder().setCustomId(`${prefix}${old}`)
            .setLabel(`Replace ${equipmentName(kind, old) ?? old}`.slice(0, 80)).setStyle(ButtonStyle.Danger);
    });
    buttons.push(new ButtonBuilder().setCustomId(`${prefix}-`).setLabel("Cancel").setStyle(ButtonStyle.Secondary));
    if (buttons.length > 25) throw new Error("Too many equipped items for replacement confirmation");
    const rows: ActionRowBuilder<ButtonBuilder>[] = [];
    for (let index = 0; index < buttons.length; index += 5) {
        rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(buttons.slice(index, index + 5)));
    }
    return { content: `All ${kind} slots are full. Confirm which equipped ${kind} to replace with **${name}**:`, components: rows };
}

export async function handleEquipmentReplacement(interaction: ButtonInteraction): Promise<void> {
    const match = /^equip_replace:(c|t):(\d{1,20}):([a-z0-9_~]+):([a-z0-9_~]+|-)$/.exec(interaction.customId);
    if (!match || match[2] !== interaction.user.id) {
        await interaction.reply({ content: "This equipment confirmation is invalid or does not belong to you.", flags: [MessageFlags.Ephemeral] });
        return;
    }
    const kind: EquipmentKind = match[1] === "c" ? "companion" : "tool";
    const [, , userId, key, replace] = match;
    const name = equipmentName(kind, key);
    if (!name) {
        await interaction.reply({ content: "That equipment no longer exists.", flags: [MessageFlags.Ephemeral] });
        return;
    }
    await interaction.deferUpdate();
    if (replace === "-") {
        await interaction.editReply({ content: "Equipment change cancelled.", components: [] });
        return;
    }
    const result = kind === "companion"
        ? await equipCompanion(userId, key, replace)
        : await equipPlayerTool(userId, key, replace);
    const messages = {
        equipped: `Equipped **${name}**, replacing **${equipmentName(kind, replace) ?? replace}**.`,
        unowned: `You no longer own that ${kind}.`,
        "already-equipped": `That ${kind} is already equipped.`,
        stale: "Your equipment or slots changed. Check your equipment and try again.",
        full: "Your equipment changed. Please try again.",
        unequipped: "Your equipment changed. Please try again.",
        "not-equipped": "Your equipment changed. Please try again.",
    };
    await interaction.editReply({ content: messages[result], components: [] });
}
