import {
    ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, DiscordAPIError, EmbedBuilder, MessageFlags, escapeMarkdown,
    type ButtonInteraction, type Client, type Message, type MessageEditOptions,
} from "discord.js";
import {
    acceptDuelChallenge, cancelDuelChallenge, getDiscordDuelMessages, getDiscordDuelViews, getDuel, getDuelStatus,
    removeDiscordDuelMessage, trackDiscordDuelMessage, updateDuel,
} from "../game/companions/companionDuelStorage.js";
import { BattleError, type BattleAction, type BattleEvent, type Battler } from "../game/companions/companionBattle.js";
import {
    BattleRequestError, getBattle, getDiscordPracticeMessages, removeDiscordPracticeMessage,
    trackDiscordPracticeMessage, updateBattle,
} from "../game/companions/companionBattleStorage.js";
import { publicMentions } from "./playerName.js";
import { companionBattleImage, type BattleBoard, type BattleBoardSide } from "./companionBattleImage.js";

type Duel = Awaited<ReturnType<typeof getDuel>>;
type Practice = NonNullable<Awaited<ReturnType<typeof getBattle>>>;
type Tracked = Awaited<ReturnType<typeof getDiscordDuelMessages>>[number];
const snapshots = new Map<string, string>();
let updating = false;

function control(id: string, label: string, style = ButtonStyle.Secondary, disabled = false) {
    return new ButtonBuilder().setCustomId(id).setLabel(label.slice(0, 80)).setStyle(style).setDisabled(disabled);
}

function boardSide(name: string, label: string, active: Battler, activeSlot: number, roster: (Battler | null)[]): BattleBoardSide {
    return {
        name, label, active: { key: active.key, gender: active.gender, name: active.name, hp: active.hp, maxHp: active.maxHp, stamina: active.stamina }, activeSlot,
        roster: roster.map(member => member ? { name: member.name, hp: member.hp, maxHp: member.maxHp } : null),
    };
}

function boardLog(log: string[], events?: BattleEvent[]): string[] {
    const specialMessages = new Set(events?.filter(event => event.kind === "special").map(event => event.messages[0]));
    return log.map(line => specialMessages.has(line) ? line.replace(/ used .*? on /, " used Special Attack on ") : line);
}

export function duelBoard(first: Duel, second: Duel): BattleBoard {
    const top = first.battle.bot.team[first.battle.bot.active];
    if (!top) throw new Error("Duel has no active opponent.");
    const result = first.battle.result;
    return {
        round: first.battle.round,
        top: boardSide(first.battle.opponent?.name ?? "Player", "Player opponent", top, first.battle.bot.active, first.battle.bot.team),
        bottom: boardSide(second.battle.opponent?.name ?? "Player", "Player", first.battle.player.team[first.battle.player.active],
            first.battle.player.active, second.battle.bot.team),
        result: result ? result === "draw" ? "Draw" :
            `Winner: ${result === "win" ? second.battle.opponent?.name : first.battle.opponent?.name}` : null,
        log: boardLog(first.battle.log, first.battle.events), maxStamina: first.rules.maxStamina,
        status: result ? first.reason ? [first.reason] : [] : [
            `${second.battle.opponent?.name ?? "Player"}: ${first.submitted ? "ready" : "choosing"}`,
            `${first.battle.opponent?.name ?? "Player"}: ${second.submitted ? "ready" : "choosing"}`,
            `Deadline: ${new Date(first.deadline).toISOString().slice(11, 19)} UTC`,
        ],
        prompt: "Both players choose a move",
    };
}

export function practiceBoard(view: Practice, playerName: string, revealedPlayerSlots: readonly number[] = []): BattleBoard {
    const battle = view.battle;
    const top = battle.bot.team[battle.bot.active];
    if (!top) throw new Error("Practice battle has no active opponent.");
    const titles = { win: "Victory!", loss: "Defeat.", draw: "Draw.", forfeit: "Battle forfeited." };
    return {
        round: battle.round,
        top: boardSide(battle.opponent?.name ?? "Arena Challenger", "Computer opponent", top, battle.bot.active, battle.bot.team),
        bottom: boardSide(playerName, "Player", battle.player.team[battle.player.active], battle.player.active,
            battle.player.team.map((member, slot) => slot === battle.player.active || revealedPlayerSlots.includes(slot) ? member : null)),
        result: battle.result ? titles[battle.result] : null, log: boardLog(battle.log, battle.events), maxStamina: view.rules.maxStamina,
    };
}

function battleControls(view: Duel | Practice, user: string, mode: "duel" | "practice", locked: boolean, shared = false) {
    const battle = view.battle;
    const active = battle.player.team[battle.player.active];
    const prefix = `${mode}:board:${view.id}:${view.revision}:${mode === "duel" ? "shared" : user}`;
    const moves = new ActionRowBuilder<ButtonBuilder>().addComponents(
        control(`${prefix}:attack`, `Attack · ${view.rules.attackCost}`, ButtonStyle.Primary, locked || (!shared && active.stamina < view.rules.attackCost)),
        control(`${prefix}:special`, `Special Attack · ${view.rules.specialCost}`, ButtonStyle.Primary, locked || (!shared && active.stamina < view.rules.specialCost)),
        control(`${prefix}:defend`, "Defend", ButtonStyle.Secondary, locked),
        control(`${prefix}:rest`, "Rest", ButtonStyle.Secondary, locked),
    );
    const options = new ActionRowBuilder<ButtonBuilder>().addComponents(
        control(`${prefix}:switch`, "Switch", ButtonStyle.Secondary, locked || (!shared && !battle.player.team.some((member, slot) => slot !== battle.player.active && member.hp > 0))),
        control(`${prefix}:forfeit`, "Forfeit", ButtonStyle.Danger),
    );
    return [moves, options];
}

function boardDescription(board: BattleBoard): string {
    const describe = (side: BattleBoardSide) =>
        `${side.name}: ${side.active.name}, HP ${side.active.hp}/${side.active.maxHp}, stamina ${side.active.stamina}/${board.maxStamina}. ` +
        `Team: ${side.roster.map(member => member ? `${member.name} ${member.hp}/${member.maxHp} HP` : "hidden").join(", ")}.`;
    return [board.result ?? `Round ${board.round}`, describe(board.top), describe(board.bottom),
        ...(board.status ?? []), ...board.log].join(" ").slice(0, 1024);
}

function privateBattle(view: Duel, user: string) {
    const battle = view.battle;
    const active = battle.player.team[battle.player.active];
    const result = battle.result;
    const team = battle.player.team.map((member, slot) =>
        `${slot + 1}. ${member.name} · HP ${member.hp}/${member.maxHp} · Stamina ${member.stamina}/${view.rules.maxStamina}` +
        ` · DMG ${member.stats.DMG} · DEF ${member.stats.DEF} · SPD ${member.stats.SPD} · CRIT ${member.stats.CRIT}`).join("\n");
    const embed = new EmbedBuilder().setTitle(result ? `Battle result: ${result}` : `Round ${battle.round}: what will ${active.name} do?`)
        .setDescription(`${view.reason && result ? `${view.reason}\n\n` : ""}Your team:\n${team}\n\n` +
            (result ? battle.log.join("\n") : view.submitted ? "Move locked in. Waiting for your opponent." :
                `Choose privately before <t:${Math.floor(new Date(view.deadline).getTime() / 1000)}:R>.`));
    if (result) return { embeds: [embed], components: [] };
    return { embeds: [embed], components: battleControls(view, user, "duel", view.submitted) };
}

export function practiceBattle(view: Practice, user: string) {
    const battle = view.battle;
    const active = battle.player.team[battle.player.active];
    const opponent = battle.bot.team[battle.bot.active];
    if (!opponent) throw new Error("Practice battle has no active opponent.");
    const effects = (member: Battler) => [
        member.shield ? `Shield ${member.shield}%` : "",
        member.weaken ? `Weakened ${member.weaken}%` : "",
        member.haste ? `Haste ${member.haste}%` : "",
        member.poison ? `Poison ${member.poison.amount}% (${member.poison.turns} rounds)` : "",
    ].filter(Boolean).join(" · ");
    const special = (member: Battler) => {
        const [name, power, effect, amount] = member.special;
        const specials = {
            heal: `heal ${amount}% max HP`, shield: `reduce the next hit by ${amount}%`,
            sap: `remove ${amount} opponent stamina`, energize: `restore ${amount} stamina`,
            pierce: `ignore ${amount}% defense`, recoil: `take ${amount}% of damage dealt as recoil`,
            poison: `poison for ${amount}% max HP per round for two rounds`,
            weaken: `weaken the opponent's next attack by ${amount}%`, haste: `gain ${amount}% speed next round`,
        };
        return `${name}: ${power}% power; ${specials[effect]}`;
    };
    const team = battle.player.team.map((member, slot) =>
        `${slot + 1}. ${member.name}${slot === battle.player.active ? " (active)" : ""} · HP ${member.hp}/${member.maxHp}` +
        ` · Stamina ${member.stamina}/${view.rules.maxStamina} · DMG ${member.stats.DMG} · DEF ${member.stats.DEF}` +
        ` · SPD ${member.stats.SPD} · CRIT ${member.stats.CRIT}%\n${special(member)}${effects(member) ? ` · ${effects(member)}` : ""}`).join("\n");
    const opponents = battle.bot.team.map((member, slot) =>
        member ? `${slot + 1}. ${member.name} · HP ${member.hp}/${member.maxHp}` : `${slot + 1}. ??? · HP hidden`).join("\n");
    const resultTitles = { win: "Victory!", loss: "Defeat.", draw: "Draw.", forfeit: "Battle forfeited." };
    const title = battle.result ? resultTitles[battle.result] : `Round ${battle.round}: what will ${active.name} do?`;
    const embed = new EmbedBuilder().setTitle(title).setDescription([
        `**${battle.opponent?.name ?? "Arena Challenger"} (computer)**\n${opponent.name} · HP ${opponent.hp}/${opponent.maxHp}` +
            ` · Stamina ${opponent.stamina}/${view.rules.maxStamina}${effects(opponent) ? `\n${effects(opponent)}` : ""}\n${opponents}`,
        `**Your team**\n${team}`,
        `Specials resolve at ${view.rules.specialSpeedPercent}% speed. Defend halves damage; rest restores ${view.rules.restGain} stamina. Switching uses your move.`,
        `**Battle log**\n${battle.log.join("\n")}`,
    ].join("\n\n").slice(0, 4096));
    return { content: "", embeds: [embed], components: battle.result ? [] : battleControls(view, user, "practice", false) };
}

async function handleBoardButton(interaction: ButtonInteraction, mode: "duel" | "practice"): Promise<void> {
    const [, action, id, revisionText, owner, choice] = interaction.customId.split(":");
    const isPublic = action === "board";
    if (isPublic) await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
    else await interaction.deferUpdate();
    try {
        const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id ?? "");
        if (!validId || !/^\d+$/.test(revisionText ?? "") || !Number.isSafeInteger(Number(revisionText)) ||
            (isPublic && mode === "duel" ? owner !== "shared" : owner !== interaction.user.id)) {
            throw new BattleRequestError("This battle control is not yours or is invalid.", 400);
        }
        const user = interaction.user.id;
        const revision = Number(revisionText);
        const view = mode === "duel" ? await getDuel(user, id) : await getBattle(user);
        if (!view || view.id !== id || view.battle.result) throw new BattleRequestError("This battle has ended or changed.", 409);
        if (view.revision !== revision) throw new BattleRequestError("Battle changed. Use the updated board.", 409);
        if (action === "boardcancel") {
            await interaction.editReply({ content: "Canceled.", components: [] });
            return;
        }
        if ((choice === "switch" && isPublic) || action === "boardpick") {
            if ("submitted" in view && view.submitted) throw new BattleRequestError("You already chose a move this round.", 409);
            if (isPublic) {
                const options = view.battle.player.team.flatMap((member, slot) => slot === view.battle.player.active ? [] : [
                    control(`${mode}:boardpick:${id}:${revision}:${user}:${slot}`, member.name, ButtonStyle.Secondary, member.hp <= 0),
                ]);
                await interaction.editReply(options.length ? {
                    content: "Choose a companion to switch to:",
                    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(...options)],
                } : { content: "There are no companions to switch to.", components: [] });
                return;
            }
        }
        if (isPublic && choice === "forfeit") {
            await interaction.editReply({
                content: mode === "duel" ? "Forfeit this battle? You will lose any bet." : "Forfeit this practice battle?",
                components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
                    control(`${mode}:boardconfirm:${id}:${revision}:${user}`, "Confirm forfeit", ButtonStyle.Danger),
                    control(`${mode}:boardcancel:${id}:${revision}:${user}`, "Keep battling"),
                )],
            });
            return;
        }
        let move: BattleAction | "forfeit";
        if (action === "boardconfirm") move = "forfeit";
        else if (action === "boardpick" && /^[0-4]$/.test(choice ?? "")) move = { move: "switch", slot: Number(choice) };
        else if (isPublic && (choice === "attack" || choice === "special" || choice === "defend" || choice === "rest")) move = { move: choice };
        else throw new BattleRequestError("Invalid battle move.", 400);
        const updated = mode === "duel"
            ? await updateDuel(user, id, revision, move)
            : await updateBattle(user, id, revision, move);
        await interaction.editReply({
            content: updated.battle.result ? "Battle ended. See the public board for the result."
                : mode === "duel" && "submitted" in updated && updated.submitted
                    ? "Move locked in. Waiting for your opponent." : "Move played. The public board is updating.",
            components: [],
        });
        void syncDiscordDuels(interaction.client).catch(error => console.error("Failed to synchronize Discord battles:", error));
    } catch (error) {
        if (!(error instanceof BattleRequestError) && !(error instanceof BattleError)) console.error("Discord battle control failed:", error);
        await interaction.editReply({
            content: error instanceof BattleRequestError || error instanceof BattleError
                ? `${error.message} Use the updated board or /battle view.`
                : "Could not complete the battle action. Use /battle view to check its current state.",
            components: [],
        });
    }
}

export async function handlePracticeButton(interaction: ButtonInteraction): Promise<void> {
    const [, action, id, revisionText, owner, extra, slotText] = interaction.customId.split(":");
    if (["board", "boardpick", "boardconfirm", "boardcancel"].includes(action)) {
        await handleBoardButton(interaction, "practice");
        return;
    }
    if (action === "open") {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        try {
            if (revisionText !== interaction.user.id) throw new BattleRequestError("Only the player can control this practice battle.", 403);
            const current = await getBattle(interaction.user.id);
            if (!current || current.id !== id) throw new BattleRequestError("This practice battle has ended or changed.", 409);
            await interaction.editReply(practiceBattle(current, interaction.user.id));
        } catch (error) {
            if (!(error instanceof BattleRequestError)) console.error("Could not open practice battle:", error);
            await interaction.editReply(error instanceof BattleRequestError ? error.message : "Could not open the practice battle. Use /battle view to retry.");
        }
        return;
    }
    await interaction.deferUpdate();
    try {
        const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id ?? "");
        if (!validId || owner !== interaction.user.id || !/^\d+$/.test(revisionText ?? "") ||
            !Number.isSafeInteger(Number(revisionText))) {
            throw new BattleRequestError("This practice battle control is not yours or is invalid.", 400);
        }
        const user = interaction.user.id;
        const revision = Number(revisionText);
        if (action === "forfeit") {
            await interaction.editReply({
                content: "Forfeit this practice battle?", embeds: [],
                components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
                    control(`practice:confirm:${id}:${revision}:${user}`, "Confirm forfeit", ButtonStyle.Danger),
                    control(`practice:cancel:${id}:${revision}:${user}`, "Keep battling"),
                )],
            });
        } else if (action === "cancel") {
            const current = await getBattle(user);
            if (!current || current.id !== id) throw new BattleRequestError("This practice battle has ended or changed.", 409);
            await interaction.editReply(practiceBattle(current, user));
        } else {
            let move: BattleAction | "forfeit";
            if (action === "confirm") move = "forfeit";
            else if (action === "move" && (extra === "attack" || extra === "special" || extra === "defend" || extra === "rest")) move = { move: extra };
            else if (action === "move" && extra === "switch" && /^[0-4]$/.test(slotText ?? "")) move = { move: "switch", slot: Number(slotText) };
            else throw new BattleRequestError("Invalid battle move.", 400);
            await interaction.editReply(practiceBattle(await updateBattle(user, id, revision, move), user));
            void syncDiscordDuels(interaction.client).catch(error => console.error("Failed to synchronize Discord battles:", error));
        }
    } catch (error) {
        if (!(error instanceof BattleRequestError) && !(error instanceof BattleError)) console.error("Discord practice battle failed:", error);
        await interaction.editReply({
            content: error instanceof BattleRequestError || error instanceof BattleError
                ? `${error.message} Use /battle view to refresh.`
                : "Could not complete the practice battle action. Use /battle view to check its current state.",
            embeds: [], components: [],
        });
    }
}

async function publicChallenge(row: Tracked) {
    const mention = await publicMentions([row.challenger!, row.challenged!]);
    return {
        content: `${mention(row.challenger!)} challenges ${mention(row.challenged!)} to a companion battle! ` +
            `${Number(row.wager) ? `$${Number(row.wager).toLocaleString()} per player; both stakes are held on acceptance.` : "No bet."} ` +
            `Expires <t:${Math.floor(row.expires_at!.getTime() / 1000)}:R>.`,
        embeds: [],
        components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
            control(`duel:accept:${row.challenge_id}`, "Accept", ButtonStyle.Success),
            control(`duel:cancel:${row.challenge_id}`, "Decline / cancel", ButtonStyle.Secondary),
        )],
        allowedMentions: { parse: [] },
    };
}

async function messageFor(client: Client, row: Tracked): Promise<Message> {
    const channel = await client.channels.fetch(row.channel_id);
    if (!channel || !channel.isTextBased() || !("messages" in channel)) throw new Error(`Cannot access duel channel ${row.channel_id}`);
    return channel.messages.fetch(row.message_id);
}

export async function syncDiscordDuels(client: Client): Promise<void> {
    if (updating) return;
    updating = true;
    try {
        for (const row of await getDiscordDuelMessages()) {
            try {
                let payload: MessageEditOptions;
                let board: BattleBoard | null = null;
                let finished = false;
                if (row.duel_id) {
                    const { first, second } = await getDiscordDuelViews(row.owner_id, row.duel_id);
                    board = duelBoard(first, second);
                    payload = {
                        content: "", embeds: [],
                        components: first.battle.result ? [] : battleControls(first, row.owner_id, "duel", false, true),
                        allowedMentions: { parse: [] },
                    };
                    finished = Boolean(first.battle.result);
                } else if (row.challenger && row.challenged && row.expires_at) {
                    payload = await publicChallenge(row);
                } else {
                    payload = { content: "This challenge is no longer available.", embeds: [], components: [] };
                    finished = true;
                }
                const key = `${row.channel_id}:${row.message_id}`;
                const snapshot = JSON.stringify({ payload, board });
                if (snapshots.get(key) !== snapshot) {
                    await (await messageFor(client, row)).edit({
                        ...payload, attachments: [],
                        files: board ? [new AttachmentBuilder(await companionBattleImage(board), {
                            name: "battle.png", description: boardDescription(board),
                        })] : [],
                    });
                    snapshots.set(key, snapshot);
                }
                if (finished) {
                    await removeDiscordDuelMessage(row.channel_id, row.message_id, row.challenge_id, row.duel_id);
                    snapshots.delete(key);
                }
            } catch (error) {
                if (error instanceof DiscordAPIError && (error.code === 10003 || error.code === 10008)) {
                    await removeDiscordDuelMessage(row.channel_id, row.message_id, row.challenge_id, row.duel_id);
                    snapshots.delete(`${row.channel_id}:${row.message_id}`);
                    console.warn(`Removed unavailable Discord duel message ${row.message_id}.`);
                    continue;
                }
                console.error("Failed to update Discord duel message %s:", row.message_id, error);
            }
        }
        for (const row of await getDiscordPracticeMessages()) {
            const key = `${row.channelId}:${row.messageId}`;
            try {
                const board = row.match ? practiceBoard(row.match, row.playerName, row.revealedPlayerSlots) : null;
                const finished = !row.match || Boolean(row.match.battle.result);
                const components = finished || !row.match ? [] : battleControls(row.match, row.playerId, "practice", false);
                const snapshot = JSON.stringify({ board, components, finished });
                if (snapshots.get(key) !== snapshot) {
                    const channel = await client.channels.fetch(row.channelId);
                    if (!channel || !channel.isTextBased() || !("messages" in channel)) throw new Error(`Cannot access practice channel ${row.channelId}`);
                    const message = await channel.messages.fetch(row.messageId);
                    await message.edit({
                        content: board ? "" : "This practice battle ended or was replaced.", embeds: [], components, attachments: [],
                        files: board ? [new AttachmentBuilder(await companionBattleImage(board), {
                            name: "battle.png", description: boardDescription(board),
                        })] : [],
                        allowedMentions: { parse: [] },
                    });
                    snapshots.set(key, snapshot);
                }
                if (finished) {
                    await removeDiscordPracticeMessage(row.channelId, row.messageId, row.battleId);
                    snapshots.delete(key);
                }
            } catch (error) {
                if (error instanceof DiscordAPIError && (error.code === 10003 || error.code === 10008)) {
                    await removeDiscordPracticeMessage(row.channelId, row.messageId, row.battleId);
                    snapshots.delete(key);
                    console.warn(`Removed unavailable Discord practice message ${row.messageId}.`);
                    continue;
                }
                console.error("Failed to update Discord practice message %s:", row.messageId, error);
            }
        }
    } finally {
        updating = false;
    }
}

export async function ensurePracticeBoard(interaction: import("discord.js").ChatInputCommandInteraction, view: Practice): Promise<string> {
    const tracked = await getDiscordPracticeMessages();
    const existing = tracked.find(row => row.channelId === interaction.channelId && row.battleId === view.id);
    if (existing) return `https://discord.com/channels/${interaction.guildId}/${existing.channelId}/${existing.messageId}`;
    const channel = interaction.channel;
    if (!interaction.inGuild() || !channel?.isSendable()) throw new Error("Cannot post practice battle updates in this channel.");
    const message = await channel.send({ content: "Preparing companion battle updates…", allowedMentions: { parse: [] } });
    try {
        await trackDiscordPracticeMessage(interaction.user.id, view.id, message.channelId, message.id);
    } catch (error) {
        await message.edit({ content: "Could not create battle updates. Use /battle view to try again.", components: [] });
        throw error;
    }
    return `https://discord.com/channels/${interaction.guildId}/${message.channelId}/${message.id}`;
}

export function startDiscordDuelUpdates(client: Client): void {
    void syncDiscordDuels(client).catch(error => console.error("Failed to synchronize Discord battles:", error));
    setInterval(() => {
        void syncDiscordDuels(client).catch(error => console.error("Failed to synchronize Discord battles:", error));
    }, 2000);
}

async function ensureBattleBoard(
    interaction: ButtonInteraction | import("discord.js").ChatInputCommandInteraction, view: Duel,
): Promise<string | null> {
    if (view.battle.result) return null;
    const tracked = await getDiscordDuelMessages();
    const existing = tracked.find(row => row.channel_id === interaction.channelId && row.duel_id === view.id);
    if (existing) return `https://discord.com/channels/${interaction.guildId}/${existing.channel_id}/${existing.message_id}`;
    const channel = interaction.channel;
    if (!interaction.inGuild() || !channel?.isSendable()) throw new Error("Cannot post battle updates in this channel.");
    const message = await channel.send({ content: "Preparing companion battle updates…", allowedMentions: { parse: [] } });
    try {
        await trackDiscordDuelMessage(interaction.user.id, message.channelId, message.id, { duelId: view.id });
    } catch (error) {
        await message.edit({ content: "Could not create battle updates. Use /battle view to try again.", components: [] });
        throw error;
    }
    return `https://discord.com/channels/${interaction.guildId}/${message.channelId}/${message.id}`;
}

export async function handleDuelButton(interaction: ButtonInteraction): Promise<void> {
    const parts = interaction.customId.split(":");
    const [, action, id, revisionText, owner, extra, slotText] = parts;
    if (["board", "boardpick", "boardconfirm", "boardcancel"].includes(action)) {
        await handleBoardButton(interaction, "duel");
        return;
    }
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
    try {
        if (!id || !uuid.test(id)) throw new BattleRequestError("Invalid battle or challenge.", 400);
        const user = interaction.user.id;
        if (action === "accept") {
            const view = await acceptDuelChallenge(user, id);
            try {
                const link = await ensureBattleBoard(interaction, view);
                await interaction.editReply(link ? `Battle accepted. [Open the battle board](${link}).` : "Battle accepted, but it has already ended.");
            } catch (error) {
                console.error("Could not publish Discord battle updates:", error);
                await interaction.editReply("Battle accepted, but live updates could not be posted. Use /battle view to check or retry.");
            }
        } else if (action === "cancel") {
            await cancelDuelChallenge(user, id);
            await interaction.editReply("Challenge canceled or declined.");
        } else if (action === "open") {
            await interaction.editReply(privateBattle(await getDuel(user, id), user));
        } else if ((action === "move" || action === "forfeit" || action === "confirm") && owner === user &&
            /^\d+$/.test(revisionText ?? "") && Number.isSafeInteger(Number(revisionText))) {
            const revision = Number(revisionText);
            if (action === "forfeit") {
                await interaction.editReply({
                    content: "Forfeit this battle? You will lose any bet.",
                    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
                        control(`duel:confirm:${id}:${revision}:${user}`, "Confirm forfeit", ButtonStyle.Danger),
                    )],
                });
            } else {
                let move: BattleAction | "forfeit";
                if (action === "confirm") move = "forfeit";
                else if (extra === "attack" || extra === "special" || extra === "defend" || extra === "rest") move = { move: extra };
                else if (extra === "switch" && /^[0-4]$/.test(slotText ?? "")) move = { move: "switch", slot: Number(slotText) };
                else throw new BattleRequestError("Invalid battle move.", 400);
                await interaction.editReply(privateBattle(await updateDuel(user, id, revision, move), user));
            }
        } else throw new BattleRequestError("This battle control is not yours or is invalid.", 400);
        void syncDiscordDuels(interaction.client).catch(error => console.error("Failed to synchronize Discord battles:", error));
    } catch (error) {
        if (!(error instanceof BattleRequestError) && !(error instanceof BattleError)) console.error("Discord duel interaction failed:", error);
        await interaction.editReply(error instanceof BattleRequestError || error instanceof BattleError
            ? `${error.message} Use /battle view or Choose move to refresh.`
            : "Could not complete the battle action. Use /battle view to check its current state.");
    }
}

export async function publishDuelStatus(interaction: import("discord.js").ChatInputCommandInteraction): Promise<void> {
    const status = await getDuelStatus(interaction.user.id);
    const owed = status.owed === "0" ? "" :
        `Unclaimed winnings: $${BigInt(status.owed).toLocaleString()}. Use /battle view after spending balance to claim the remainder.`;
    if (!status.match && !status.challenges.length) {
        await interaction.editReply(["You have no active battle or pending challenges.", owed].filter(Boolean).join("\n"));
        return;
    }
    if (status.match) {
        try {
            const link = await ensureBattleBoard(interaction, status.match);
            await interaction.editReply([link ? `[Open the battle board](${link}).` : "This battle has ended.", owed].filter(Boolean).join("\n"));
            void syncDiscordDuels(interaction.client).catch(error => console.error("Failed to synchronize Discord battles:", error));
        } catch (error) {
            console.error("Could not publish Discord battle updates:", error);
            await interaction.editReply("Could not post live battle updates in this channel. Use /battle view to retry.");
        }
        return;
    }
    const visible = status.challenges.slice(0, 5);
    const rows = visible.map((challenge, index) => new ActionRowBuilder<ButtonBuilder>().addComponents(
        ...(challenge.incoming ? [control(`duel:accept:${challenge.id}`, `Accept #${index + 1}`, ButtonStyle.Success)] : []),
        control(`duel:cancel:${challenge.id}`, `${challenge.incoming ? "Decline" : "Cancel"} #${index + 1}`),
    ));
    const details = visible.map((challenge, index) =>
        `#${index + 1} ${challenge.incoming ? "From" : "To"} ${escapeMarkdown(challenge.opponent)}: $${challenge.wager.toLocaleString()} per player.`);
    await interaction.editReply({
        content: ["Pending challenges. Both bets are held when accepted:", ...details, owed].filter(Boolean).join("\n"),
        components: rows, allowedMentions: { parse: [] },
    });
}

