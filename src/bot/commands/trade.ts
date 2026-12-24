import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, SlashCommandBuilder, escapeMarkdown,
    type ButtonInteraction, type ChatInputCommandInteraction } from "discord.js";
import {
    TradeError, acceptTrade, addTradeAsset, cancelTrade, claimTradeAsset, confirmTrade, createTrade,
    activeTradeId, getTrade, listTrades, removeTradeAsset, setTradeReady, trackDiscordTradeMessage, tradeInventory,
} from "../../game/economy/tradeStorage.js";
import { anonymousNames } from "../../web/anonymousPlayers.js";
import { mentionsHiding, publicMentions } from "../playerName.js";
import { websiteUrl } from "../website.js";

const kinds = ["item", "companion", "lootbox", "boost", "money"] as const;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function inventoryKey(asset: Awaited<ReturnType<typeof tradeInventory>>[number]): string {
    return "instanceId" in asset && typeof asset.instanceId === "string" ? asset.instanceId : asset.key;
}

function describeAsset(asset: Awaited<ReturnType<typeof getTrade>>["assets"][number], label = "offer"): string {
    const name = escapeMarkdown(typeof asset.details.name === "string" ? asset.details.name : asset.key);
    if (asset.kind === "money") return `$${asset.quantity.toLocaleString()} [${label} #${asset.id}]`;
    if (asset.kind === "companion") {
        const copy = asset.details.companion;
        if (typeof copy === "object" && copy && "id" in copy && "gender" in copy && "potential" in copy)
            return `${name}${"nickname" in copy && copy.nickname ? ` (${escapeMarkdown(String(copy.nickname))})` : ""} #${String(copy.id)} (${String(copy.gender)}, ${JSON.stringify(copy.potential)}) [${label} #${asset.id}]`;
    }
    if (asset.kind === "lootbox") return asset.details.kind === "vote"
        ? `Vote Crate · rarity ×${String(asset.details.rarityMultiplier)} [${label} #${asset.id}]`
        : `${String(asset.details.rarity)} lootbox [${label} #${asset.id}]`;
    if (asset.kind === "boost") return `${String(asset.details.bonus_type)} ×${String(asset.details.multiplier)} for ${String(asset.details.duration_minutes)} min [${label} #${asset.id}]`;
    return `${name} ×${asset.quantity} [${label} #${asset.id}]`;
}

export async function tradeView(user: string, id: string, page = 0, shared = false) {
    const trade = await getTrade(user, id);
    const names = await anonymousNames([trade.inviter, trade.invitee]);
    const mention = mentionsHiding(names);
    const first = shared ? trade.inviter : user;
    const mine = trade.assets.filter(asset => asset.owner_id === first);
    const theirs = trade.assets.filter(asset => asset.owner_id !== first);
    const pages = Math.max(1, Math.ceil(Math.max(mine.length, theirs.length) / 4));
    page = Math.max(0, Math.min(page, pages - 1));
    const display = (assets: typeof mine) => assets.slice(page * 4, (page + 1) * 4).map(asset => describeAsset(asset)).join("\n") || "Nothing on this page.";
    const embed = new EmbedBuilder().setTitle("Player trade").setDescription(
        `Players: ${mention(trade.inviter)} and ${mention(trade.invitee)}\nStatus: ${trade.status}\n` +
        `Ready: ${trade.ready_a ? "yes" : "no"} / ${trade.ready_b ? "yes" : "no"}\n` +
        `Confirmed: ${trade.confirm_a ? "yes" : "no"} / ${trade.confirm_b ? "yes" : "no"}\n` +
        `Expires: <t:${Math.floor(new Date(trade.expires_at).getTime() / 1000)}:R>\n` +
        `Changes reset both players' ready and confirmation states. Page ${page + 1}/${pages}.`,
    ).addFields(
        { name: shared ? `${names.get(trade.inviter) ?? trade.inviter}'s offer` : "Your offer", value: display(mine) },
        { name: shared ? `${names.get(trade.invitee) ?? trade.invitee}'s offer` : "Their offer", value: display(theirs) },
    );
    const action = (name: string, label: string, style: ButtonStyle, disabled = false) =>
        new ButtonBuilder().setCustomId(`trade:${id}:${trade.revision}:${name}:${page}`).setLabel(label).setStyle(style).setDisabled(disabled);
    const row = new ActionRowBuilder<ButtonBuilder>();
    if (trade.status === "invited") row.addComponents(action("accept", "Accept invitation", ButtonStyle.Success));
    if (trade.status === "active") {
        const ready = trade.inviter === user ? trade.ready_a : trade.ready_b;
        const confirmed = trade.inviter === user ? trade.confirm_a : trade.confirm_b;
        row.addComponents(action("ready", "Ready", ButtonStyle.Primary, !shared && ready));
        if (trade.ready_a && trade.ready_b) row.addComponents(action("confirm", "Confirm trade", ButtonStyle.Success, !shared && confirmed));
    }
    if (trade.status === "active" || trade.status === "invited") row.addComponents(action("cancel", "Cancel", ButtonStyle.Danger));
    row.addComponents(action("refresh", "Refresh", ButtonStyle.Secondary));
    const navigation = new ActionRowBuilder<ButtonBuilder>().addComponents(
        action("previous", "Previous", ButtonStyle.Secondary, page === 0),
        action("next", "Next", ButtonStyle.Secondary, page === pages - 1),
        new ButtonBuilder().setLabel("Open on website").setStyle(ButtonStyle.Link).setURL(websiteUrl(`/trade?id=${id}`)),
    );
    return { embeds: [embed], components: [row, navigation], allowedMentions: { parse: [] } };
}

export async function handleTradeButton(interaction: ButtonInteraction): Promise<void> {
    const match = /^trade:([0-9a-f-]{36}):(\d+):(accept|ready|confirm|cancel|refresh|previous|next):(\d+)$/i.exec(interaction.customId);
    if (!match || !uuid.test(match[1])) {
        await interaction.reply({ content: "Invalid trade control.", flags: MessageFlags.Ephemeral }); return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const [, id, revisionText, action, pageText] = match;
    const user = interaction.user.id;
    const revision = Number(revisionText);
    let page = Number(pageText);
    try {
        if (action === "accept") await acceptTrade(user, id);
        else if (action === "ready") await setTradeReady(user, id, revision);
        else if (action === "confirm") await confirmTrade(user, id, revision);
        else if (action === "cancel") await cancelTrade(user, id);
        else if (action === "previous") page--;
        else if (action === "next") page++;
        await interaction.editReply(await tradeView(user, id, page));
    } catch (error) {
        if (!(error instanceof TradeError)) console.error("Trade button failed:", error);
        await interaction.editReply(error instanceof TradeError ? error.message : "Trade action failed. Please try again.");
    }
}

export async function tradeChoices(user: string, command: string, search: string) {
    let choices: { name: string; value: string }[];
    if (command === "add") {
        const assets = await tradeInventory(user);
        choices = [{ name: "Money", value: "money" }, ...assets.map(asset => ({
            name: `${asset.name}${"instanceId" in asset ? ` #${asset.instanceId}` : ""} · ${asset.quantity} available`.slice(0, 100),
            value: `${asset.kind}:${inventoryKey(asset)}`,
        }))];
    } else if (command === "remove") {
        const trade = await getTrade(user, await activeTradeId(user));
        choices = trade.assets.filter(asset => asset.owner_id === user).map(asset => ({
            name: describeAsset(asset).slice(0, 100), value: asset.id,
        }));
    } else if (command === "claim") {
        const { claims } = await listTrades(user);
        choices = claims.map(asset => ({ name: describeAsset(asset, "claim").slice(0, 100), value: asset.id }));
    } else return [];
    return choices.filter(choice => `${choice.name} ${choice.value}`.toLowerCase().includes(search.toLowerCase())).slice(0, 25);
}

async function trackReply(interaction: ChatInputCommandInteraction, id: string): Promise<boolean> {
    if (!interaction.inGuild()) return true;
    try {
        const message = await interaction.fetchReply();
        await trackDiscordTradeMessage(id, interaction.guildId, message.channelId, message.id);
        return true;
    } catch (error) {
        console.error("Could not track Discord trade message:", error);
        return false;
    }
}

export default {
    devMode: false,
    data: new SlashCommandBuilder().setName("trade").setDescription("Trade with another player.")
        .addSubcommand(command => command.setName("invite").setDescription("Invite a player to trade.")
            .addUserOption(option => option.setName("player").setDescription("Player to invite").setRequired(true)))
        .addSubcommand(command => command.setName("list").setDescription("Show your trades and claims."))
        .addSubcommand(command => command.setName("view").setDescription("View your active trade and its controls."))
        .addSubcommand(command => command.setName("add").setDescription("Reserve an asset in your offer.")
            .addStringOption(option => option.setName("asset").setDescription("Choose an owned asset or money").setRequired(true).setAutocomplete(true))
            .addIntegerOption(option => option.setName("quantity").setDescription("Amount to offer (default 1)").setMinValue(1).setMaxValue(1_000_000_000)))
        .addSubcommand(command => command.setName("remove").setDescription("Remove an offered asset.")
            .addStringOption(option => option.setName("offer").setDescription("Choose an offered asset").setRequired(true).setAutocomplete(true)))
        .addSubcommand(command => command.setName("claim").setDescription("Claim an overflowed trade asset.")
            .addStringOption(option => option.setName("claim").setDescription("Choose a claim").setRequired(true).setAutocomplete(true)))
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        const command = interaction.options.getSubcommand();
        const shared = interaction.inGuild() && (command === "invite" || command === "view");
        await interaction.deferReply({ flags: interaction.inGuild() && !shared ? MessageFlags.Ephemeral : undefined });
        const user = interaction.user.id;
        try {
            if (command === "invite") {
                const target = interaction.options.getUser("player", true);
                if (target.bot) throw new TradeError("You cannot trade with a bot.");
                const id = await createTrade(user, target.id);
                const mention = await publicMentions([user]);
                const accept = new ButtonBuilder().setCustomId(`trade:${id}:0:accept:0`)
                    .setLabel("Accept invitation").setStyle(ButtonStyle.Success);
                await interaction.editReply({
                    content: `<@${target.id}>, ${mention(user)} invited you to trade. This invitation is pending until you accept.`,
                    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(accept)], allowedMentions: { users: [target.id] },
                });
                if (!await trackReply(interaction, id)) await interaction.followUp({
                    content: "The invitation was created, but automatic Discord updates could not be enabled. Use the website or /trade view.",
                    flags: MessageFlags.Ephemeral,
                });
            } else if (command === "list") {
                const { trades, claims } = await listTrades(user);
                const others = trades.map(trade => trade.inviter === user ? trade.invitee : trade.inviter);
                const names = await anonymousNames(others);
                const mention = mentionsHiding(names);
                const lines = trades.slice(0, 6).map(trade => {
                    const discord = trade.guild_id && trade.channel_id && trade.message_id
                        ? ` · [Discord](https://discord.com/channels/${trade.guild_id}/${trade.channel_id}/${trade.message_id})` : "";
                    return `${trade.status} · ${mention(trade.inviter === user ? trade.invitee : trade.inviter)} · [Website](${websiteUrl(`/trade?id=${trade.id}`)})${discord}`;
                });
                const claimLines = claims.map(asset => describeAsset(asset, "claim"));
                const incoming = trades.filter(trade => trade.status === "invited" && trade.invitee === user).slice(0, 5);
                const components = incoming.length ? [new ActionRowBuilder<ButtonBuilder>().addComponents(incoming.map(trade =>
                    new ButtonBuilder().setCustomId(`trade:${trade.id}:${trade.revision}:accept:0`)
                        .setLabel(`Accept ${names.get(trade.inviter) ?? trade.inviter}`.slice(0, 80)).setStyle(ButtonStyle.Success)))] : [];
                await interaction.editReply({ content: `Trades:\n${lines.join("\n") || "None"}\n\nClaims:\n${(claimLines.slice(0, 5).join("\n") || "None").slice(0, 500)}\n\nVisit the website to see more.`, components, allowedMentions: { parse: [] } });
            } else if (command === "claim") {
                await claimTradeAsset(user, interaction.options.getString("claim", true));
                await interaction.editReply("Claim received.");
            } else {
                const id = await activeTradeId(user);
                if (command === "add" || command === "remove") {
                    const trade = await getTrade(user, id);
                    if (command === "add") {
                        const selected = interaction.options.getString("asset", true);
                        const inventory = await tradeInventory(user);
                        const asset = inventory.find(entry => `${entry.kind}:${inventoryKey(entry)}` === selected);
                        const kind = selected === "money" ? "money" : kinds.find(value => value === asset?.kind);
                        if (!kind || (kind !== "money" && !asset)) throw new TradeError("Choose an available asset from autocomplete.");
                        const key = asset ? inventoryKey(asset) : "money";
                        await addTradeAsset(user, id, trade.revision, { kind, key,
                            quantity: interaction.options.getInteger("quantity") ?? 1 });
                    } else await removeTradeAsset(user, id, trade.revision, interaction.options.getString("offer", true));
                }
                await interaction.editReply(await tradeView(user, id, 0, shared));
                if (shared && !await trackReply(interaction, id)) await interaction.followUp({
                    content: "This trade view could not be kept updated. Use /trade view again or open the website.",
                    flags: MessageFlags.Ephemeral,
                });
            }
        } catch (error) {
            if (!(error instanceof TradeError)) console.error("Trade command failed:", error);
            await interaction.editReply(error instanceof TradeError ? error.message : "Trade action failed. Please try again.");
        }
    },
};
