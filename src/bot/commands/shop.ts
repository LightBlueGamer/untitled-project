import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, SlashCommandBuilder, StringSelectMenuBuilder,
    type ButtonInteraction, type ChatInputCommandInteraction, type StringSelectMenuInteraction,
} from "discord.js";
import Player from "../../classes/Player.js";
import { BotShopError, buyBotShopItem, getBotShop } from "../../game/economy/botShop.js";
import { items } from "../../resources/items.js";
import { websiteUrl } from "../website.js";

const maxListed = 25;
const quantities = [1, 5, 10];
const amount = (value: number) => value.toLocaleString("en-US");
const stockLabel = (quantity: number) => quantity ? `${amount(quantity)} left` : "sold out";

const storeButton = () => new ButtonBuilder().setLabel("Open the Store").setStyle(ButtonStyle.Link).setURL(websiteUrl("/store"));

async function loadShop(userId: string) {
    const [shop, player] = await Promise.all([getBotShop(), Player.findById(userId)]);
    return { shop, balance: player?.balance ?? 0 };
}
type Shop = Awaited<ReturnType<typeof loadShop>>;

function listView({ shop, balance }: Shop, notice = "") {
    const listed = [...shop.items].sort((a, b) => Number(b.quantity > 0) - Number(a.quantity > 0)).slice(0, maxListed);
    const available = listed.filter(item => item.quantity > 0);
    const lines = listed.map(item => `**${item.name}** · ${item.rarity} · $${amount(item.price)} · ${stockLabel(item.quantity)}`);
    if (shop.items.length > listed.length) lines.push(`…and ${shop.items.length - listed.length} more in the Store`);
    const links = new ActionRowBuilder<ButtonBuilder>().addComponents(storeButton());
    return {
        content: notice,
        embeds: [new EmbedBuilder().setTitle("Bot Shop").setDescription([
            `Restocks <t:${Math.floor(shop.nextRefreshAt.getTime() / 1000)}:R> · Your wallet: $${amount(balance)}`,
            lines.join("\n") || "The shop is empty right now.",
        ].join("\n\n"))],
        components: available.length ? [
            new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder()
                .setCustomId("shop:item").setPlaceholder("Choose an item to buy")
                .addOptions(available.map(item => ({
                    label: item.name.slice(0, 100), value: item.key,
                    description: `$${amount(item.price)} · ${stockLabel(item.quantity)}`,
                })))),
            links,
        ] : [links],
    };
}

function itemView(state: Shop, key: string, notice = "") {
    const { shop, balance } = state;
    const item = shop.items.find(entry => entry.key === key);
    if (!item?.quantity) return listView(state, notice || "That item is no longer in stock.");
    return {
        content: notice,
        embeds: [new EmbedBuilder().setTitle(item.name).setDescription(item.description).addFields(
            { name: "Price", value: `$${amount(item.price)} each`, inline: true },
            { name: "Stock", value: stockLabel(item.quantity), inline: true },
            { name: "Your wallet", value: `$${amount(balance)}`, inline: true },
            { name: "Type", value: `${item.rarity} ${item.category}`, inline: true },
        )],
        components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
            ...quantities.filter(quantity => quantity <= item.quantity).map(quantity => new ButtonBuilder()
                .setCustomId(`shop:buy:${shop.generation}:${item.price}:${quantity}:${key}`)
                .setLabel(`Buy ${quantity} · $${amount(item.price * quantity)}`)
                .setStyle(ButtonStyle.Success).setDisabled(item.price * quantity > balance)),
            new ButtonBuilder().setCustomId("shop:list").setLabel("Back").setStyle(ButtonStyle.Secondary),
            storeButton(),
        )],
    };
}

async function buy(userId: string, generation: string, price: number, quantity: number, key: string): Promise<string> {
    try {
        await buyBotShopItem(userId, key, quantity, generation, price);
        return `You bought **${quantity} × ${items[key]?.name ?? key}** for $${amount(price * quantity)}.`;
    } catch (error) {
        if (!(error instanceof BotShopError)) throw error;
        return error.message;
    }
}

export async function handleShopComponent(interaction: ButtonInteraction | StringSelectMenuInteraction): Promise<void> {
    const userId = interaction.user.id;
    if (interaction.isStringSelectMenu() && interaction.customId === "shop:item") {
        await interaction.deferUpdate();
        await interaction.editReply(itemView(await loadShop(userId), interaction.values[0]));
        return;
    }
    if (interaction.customId === "shop:list") {
        await interaction.deferUpdate();
        await interaction.editReply(listView(await loadShop(userId)));
        return;
    }
    const match = /^shop:buy:([1-9]\d{0,18}):([1-9]\d{0,15}):(1|5|10):(\w+)$/.exec(interaction.customId);
    if (!match) {
        await interaction.reply({ content: "Run `/shop` to open the Bot Shop again.", flags: [MessageFlags.Ephemeral] });
        return;
    }
    const [, generation, price, quantity, key] = match;
    await interaction.update({ components: [] });
    const notice = await buy(userId, generation, Number(price), Number(quantity), key);
    await interaction.editReply(itemView(await loadShop(userId), key, notice));
}

export default {
    devMode: false,
    data: new SlashCommandBuilder()
        .setName("shop")
        .setDescription("Privately browse the Bot Shop and buy items from its current stock.")
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        await interaction.editReply(listView(await loadShop(interaction.user.id)));
    },
};
