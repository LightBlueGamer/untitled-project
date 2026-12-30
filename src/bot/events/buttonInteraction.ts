import { ButtonComponent, ButtonInteraction, MessageFlags } from "discord.js";
import Player, { PlayerConflictError } from "../../classes/Player.js";
import { PrestigeBuff } from "../../resources/prestigeBuffs.js";
import { getPrestigeBuff } from "../../resources/functions.js";
import { handleCompanionListButton } from "../commands/companion.js";
import { handleCatchButton } from "../companionEncounters.js";
import { getCompanion } from "../../resources/companions.js";
import { getLootboxBonuses, savePlayerWithLootbox } from "../../game/items/lootboxStorage.js";
import { rollLootboxRarity } from "../../resources/lootboxes.js";
import { type Rarity } from "../../resources/rarities.js";
import { debugLog } from "../../web/debugSettings.js";
import { handleSkillButton } from "../commands/skills.js";
import { handleAuctionButton } from "../commands/auction.js";
import { handleLeaderboardButton } from "../commands/leaderboard.js";
import { handleEquipmentReplacement } from "../equipmentInteractions.js";
import { handleDuelButton, handlePracticeButton } from "../companionDuels.js";
import { handleTradeButton } from "../commands/trade.js";
import { handleStartFlowButton } from "../commands/start.js";
import { handleGameComponent, isGameComponent } from "../gameComponents.js";
import { reportBotError } from "../errorReporting.js";

export default {
    name: "buttonInteraction",
    once: false,
    async execute(interaction: ButtonInteraction) {
        const { user, client } = interaction;
        if (user.bot) return;

        if (interaction.customId.startsWith("start:flow:")) {
            try {
                await handleStartFlowButton(interaction);
            } catch (error) {
                reportBotError("First-session guide button", error);
                if (!interaction.replied && !interaction.deferred) {
                    await interaction.reply({
                        content: "Could not load that guide step. Run `/start` to try again.",
                        flags: [MessageFlags.Ephemeral],
                    });
                }
            }
            return;
        }

        if (interaction.customId.startsWith("trade:")) {
            await handleTradeButton(interaction);
            return;
        }
        if (interaction.customId.startsWith("practice:")) {
            await handlePracticeButton(interaction);
            return;
        }
        if (interaction.customId.startsWith("duel:")) {
            await handleDuelButton(interaction);
            return;
        }

        if (interaction.customId.startsWith("equip_replace:")) {
            try {
                await handleEquipmentReplacement(interaction);
            } catch (error) {
                reportBotError("Equipment replacement button", error);
                const content = "Could not confirm the equipment change. Check your equipment before trying again.";
                if (interaction.deferred) await interaction.editReply({ content, components: [] });
                else if (!interaction.replied) await interaction.reply({ content, flags: [MessageFlags.Ephemeral] });
            }
            return;
        }

        if (interaction.customId.startsWith("leaderboard:")) {
            try {
                await handleLeaderboardButton(interaction);
            } catch (error) {
                reportBotError("Leaderboard button", error);
                if (interaction.deferred) await interaction.editReply({ content: "Could not load the leaderboard. Please try again." });
                else if (!interaction.replied) await interaction.reply({ content: "Could not load the leaderboard. Please try again.", flags: [MessageFlags.Ephemeral] });
            }
            return;
        }

        if (isGameComponent(interaction.customId)) {
            await handleGameComponent(interaction);
            return;
        }

        if (interaction.customId.startsWith("auction:")) {
            try {
                await handleAuctionButton(interaction);
            } catch (error) {
                reportBotError("Auction button", error);
                const message = { content: "Could not load the auctions. Please try again.", flags: MessageFlags.Ephemeral } as const;
                if (interaction.deferred) await interaction.followUp(message);
                else if (!interaction.replied) await interaction.reply(message);
            }
            return;
        }

        if (interaction.customId.startsWith("skills:")) {
            try {
                await handleSkillButton(interaction);
            } catch (error) {
                reportBotError("Skill button", error);
                const content = "Could not complete the skill action. The unlock may have succeeded; use /skills to check your current progress.";
                if (interaction.deferred) await interaction.editReply({ content, embeds: [], components: [] });
                else if (!interaction.replied) await interaction.reply({ content, flags: [MessageFlags.Ephemeral] });
            }
            return;
        }

        if (interaction.customId.startsWith("companion_catch:")) {
            try {
                await handleCatchButton(interaction);
            } catch (error) {
                reportBotError("Companion catch button", error);
                if (interaction.deferred) await interaction.editReply("Could not catch the companion. Please try again.");
                else if (!interaction.replied) await interaction.reply({ content: "Could not catch the companion. Please try again.", flags: [MessageFlags.Ephemeral] });
            }
            return;
        }

        if (interaction.customId.startsWith("companion_list:")) {
            try {
                await handleCompanionListButton(interaction);
            } catch (error) {
                reportBotError("Companion list button", error);
                const message = { content: "Could not load your companions. Please try again.", flags: MessageFlags.Ephemeral } as const;
                if (interaction.deferred) await interaction.followUp(message);
                else if (!interaction.replied) await interaction.reply(message);
            }
            return;
        }

        if(interaction.customId.startsWith("prestige_buff_")) {
            try {
                const buff: PrestigeBuff = getPrestigeBuff(interaction.customId.split("_")[2]);
                let unequipped: string[] = [];
                let lootbox: Rarity;
                const roll = Math.random();
                for (let attempt = 0; ; attempt++) {
                    const player = await Player.get(user.id, client);
                    if (!player.prestigeInfo.canPrestige ||
                        !player.temporaryPrestigeBuffData?.some((choice) => choice.id === buff.id)) {
                        await interaction.reply({
                            content: "This prestige choice is no longer available. Use /prestige to check your current options.",
                            flags: [MessageFlags.Ephemeral],
                        });
                        return;
                    }
                    const bonuses = await getLootboxBonuses(player.id);
                    lootbox = rollLootboxRarity("prestige", player.prestigeLevel + 1,
                        player.lootboxRarityMultiplier * bonuses.lootboxRarity, () => roll);
                    const previouslyEquipped = player.equippedCompanions;
                    player.prestige(() => buff.buff(player)).clearTemporaryPrestigeBuffData();
                    unequipped = previouslyEquipped.filter(key => !player.equippedCompanions.includes(key));
                    try {
                        await savePlayerWithLootbox(player, lootbox);
                        break;
                    } catch (error) {
                        if (!(error instanceof PlayerConflictError) || attempt >= 2) throw error;
                    }
                }
                debugLog("lootboxes", interaction.channelId,
                    `Prestige lootbox chance: 100% (guaranteed); awarded ${lootbox} lootbox`,
                    { userId: user.id, username: user.username, guild: interaction.guild?.name,
                        channel: interaction.channel && "name" in interaction.channel ? interaction.channel.name ?? undefined : undefined });
                await interaction.reply({
                    content: `You selected the ${(interaction.component as ButtonComponent).label} buff! Your experience, level, skills, and skill points have been reset, but you kept your money. ${buff.description} You received a **${lootbox} lootbox**; open it with \`/lootbox open\`.${unequipped.length ? ` Unequipped due to lost slots: ${unequipped.map(key => getCompanion(key)?.name ?? key).join(", ")}.` : ""}`,
                    flags: [MessageFlags.Ephemeral]
                });
            } catch (error) {
                reportBotError("Prestige button", error);
                if (!interaction.replied && !interaction.deferred) {
                    await interaction.reply({
                        content: "Could not prestige. Please try again.",
                        flags: [MessageFlags.Ephemeral],
                    });
                }
            }
        }
    },
};