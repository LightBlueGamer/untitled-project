import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, SlashCommandBuilder, escapeMarkdown,
    type ButtonInteraction, type ChatInputCommandInteraction } from "discord.js";
import {
    TradeError, acceptTrade, addTradeAsset, cancelTrade, claimTradeAsset, confirmTrade, createTrade,
    getTrade, listTrades, removeTradeAsset, setTradeReady, tradeInventory,
} from "../../tradeStorage.js";
import { websiteUrl } from "../website.js";

const kinds = ["item", "companion", "lootbox", "boost", "money"] as const;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

export async function tradeView(user: string, id: string, page = 0) {
    const trade = await getTrade(user, id);
    const mine = trade.assets.filter(asset => asset.owner_id === user);
    const theirs = trade.assets.filter(asset => asset.owner_id !== user);
    const pages = Math.max(1, Math.ceil(Math.max(mine.length, theirs.length) / 4));
    page = Math.max(0, Math.min(page, pages - 1));
    const display = (assets: typeof mine) => assets.slice(page * 4, (page + 1) * 4).map(asset => describeAsset(asset)).join("\n") || "Nothing on this page.";
    const embed = new EmbedBuilder().setTitle(`Trade ${id}`).setDescription(
        `Players: <@${trade.inviter}> and <@${trade.invitee}>\nStatus: ${trade.status}\n` +
        `Ready: ${trade.ready_a ? "yes" : "no"} / ${trade.ready_b ? "yes" : "no"}\n` +
        `Confirmed: ${trade.confirm_a ? "yes" : "no"} / ${trade.confirm_b ? "yes" : "no"}\n` +
        `Expires: <t:${Math.floor(new Date(trade.expires_at).getTime() / 1000)}:R>\n` +
        `Changes reset both players' ready and confirmation states. Page ${page + 1}/${pages}.`,
    ).addFields({ name: "Your offer", value: display(mine) }, { name: "Their offer", value: display(theirs) });
    const action = (name: string, label: string, style: ButtonStyle, disabled = false) =>
        new ButtonBuilder().setCustomId(`trade:${id}:${trade.revision}:${name}:${page}`).setLabel(label).setStyle(style).setDisabled(disabled);
    const row = new ActionRowBuilder<ButtonBuilder>();
    if (trade.status === "invited") row.addComponents(action("accept", "Accept invitation", ButtonStyle.Success));
    if (trade.status === "active") {
        const ready = trade.inviter === user ? trade.ready_a : trade.ready_b;
        const confirmed = trade.inviter === user ? trade.confirm_a : trade.confirm_b;
        row.addComponents(action("ready", "Ready", ButtonStyle.Primary, ready));
        if (trade.ready_a && trade.ready_b) row.addComponents(action("confirm", "Confirm trade", ButtonStyle.Success, confirmed));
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

const tradeId = (option: import("discord.js").SlashCommandStringOption) => option.setName("id").setDescription("Trade ID from /trade list").setRequired(true);

export default {
    devMode: false,
    data: new SlashCommandBuilder().setName("trade").setDescription("Trade with another player.")
        .addSubcommand(command => command.setName("invite").setDescription("Invite a player to trade.")
            .addUserOption(option => option.setName("player").setDescription("Player to invite").setRequired(true)))
        .addSubcommand(command => command.setName("list").setDescription("Show your trades and claims."))
        .addSubcommand(command => command.setName("inventory").setDescription("Show assets available to trade.")
            .addIntegerOption(option => option.setName("page").setDescription("Inventory page").setMinValue(1)))
        .addSubcommand(command => command.setName("view").setDescription("View a trade and its controls.").addStringOption(tradeId))
        .addSubcommand(command => command.setName("add").setDescription("Reserve an asset in your offer.")
            .addStringOption(tradeId)
            .addStringOption(option => option.setName("kind").setDescription("Asset type").setRequired(true)
                .addChoices(...kinds.map(kind => ({ name: kind, value: kind }))))
            .addStringOption(option => option.setName("asset").setDescription("Item key or copy ID from /trade inventory; use money for money").setRequired(true))
            .addIntegerOption(option => option.setName("quantity").setDescription("Amount to offer (default 1)").setMinValue(1).setMaxValue(1_000_000_000)))
        .addSubcommand(command => command.setName("remove").setDescription("Remove an offered asset.")
            .addStringOption(tradeId).addStringOption(option => option.setName("offer").setDescription("Offer number shown in trade view").setRequired(true)))
        .addSubcommand(command => command.setName("claim").setDescription("Claim an overflowed trade asset.")
            .addStringOption(option => option.setName("claim").setDescription("Claim number from /trade list").setRequired(true)))
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        const command = interaction.options.getSubcommand();
        await interaction.deferReply({ flags: command === "invite" ? undefined : MessageFlags.Ephemeral });
        const user = interaction.user.id;
        try {
            if (command === "invite") {
                const target = interaction.options.getUser("player", true);
                if (target.bot) throw new TradeError("You cannot trade with a bot.");
                const id = await createTrade(user, target.id);
                const accept = new ButtonBuilder().setCustomId(`trade:${id}:0:accept:0`)
                    .setLabel("Accept invitation").setStyle(ButtonStyle.Success);
                await interaction.editReply({
                    content: `<@${target.id}>, <@${user}> invited you to trade. This invitation is pending until you accept.`,
                    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(accept)], allowedMentions: { users: [target.id] },
                });
            } else if (command === "list") {
                const { trades, claims } = await listTrades(user);
                const lines = trades.map(trade => `${trade.id} · ${trade.status} · <@${trade.inviter === user ? trade.invitee : trade.inviter}>`);
                const claimLines = claims.map(asset => describeAsset(asset, "claim"));
                const incoming = trades.filter(trade => trade.status === "invited" && trade.invitee === user).slice(0, 5);
                const components = incoming.length ? [new ActionRowBuilder<ButtonBuilder>().addComponents(incoming.map(trade =>
                    new ButtonBuilder().setCustomId(`trade:${trade.id}:${trade.revision}:accept:0`)
                        .setLabel(`Accept ${trade.inviter}`.slice(0, 80)).setStyle(ButtonStyle.Success)))] : [];
                await interaction.editReply({ content: `Trades:\n${(lines.slice(0, 15).join("\n") || "None").slice(0, 800)}\n\nClaims:\n${(claimLines.slice(0, 15).join("\n") || "None").slice(0, 800)}\n\nUse /trade view or visit the website to see more.`, components, allowedMentions: { parse: [] } });
            } else if (command === "inventory") {
                const assets = await tradeInventory(user);
                const pages = Math.max(1, Math.ceil(assets.length / 10));
                const page = Math.min(interaction.options.getInteger("page") ?? 1, pages);
                const lines = assets.slice((page - 1) * 10, page * 10)
                    .map(asset => `${asset.kind}: ${asset.name} · ${"instanceId" in asset ? asset.instanceId : asset.key} ×${asset.quantity}`);
                await interaction.editReply(`Available assets (page ${page}/${pages}):\n${lines.join("\n") || "None"}\nUse /trade inventory page:<number> for more. Money can be added directly.`);
            } else if (command === "claim") {
                await claimTradeAsset(user, interaction.options.getString("claim", true));
                await interaction.editReply("Claim received.");
            } else {
                const id = interaction.options.getString("id", true);
                if (!uuid.test(id)) throw new TradeError("Invalid trade ID.");
                if (command === "add" || command === "remove") {
                    const trade = await getTrade(user, id);
                    if (command === "add") {
                        const kind = kinds.find(value => value === interaction.options.getString("kind", true));
                        if (!kind) throw new TradeError("Invalid asset type.");
                        await addTradeAsset(user, id, trade.revision, { kind, key: interaction.options.getString("asset", true),
                            quantity: interaction.options.getInteger("quantity") ?? 1 });
                    } else await removeTradeAsset(user, id, trade.revision, interaction.options.getString("offer", true));
                }
                await interaction.editReply(await tradeView(user, id));
            }
        } catch (error) {
            if (!(error instanceof TradeError)) console.error("Trade command failed:", error);
            await interaction.editReply(error instanceof TradeError ? error.message : "Trade action failed. Please try again.");
        }
    },
};
