import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, escapeMarkdown, MessageFlags, SlashCommandBuilder,
    type ButtonInteraction, type ChatInputCommandInteraction,
} from "discord.js";
import { listAuctions, minimumBid, playerAuctions, type AuctionListing, type PlayerAuction } from "../../game/economy/auctionStorage.js";
import { anonymousNames } from "../../web/anonymousPlayers.js";
import { websiteUrl } from "../website.js";

const pageSize = 5;
const shownPerSection = 5;

const plain = (text: string) => escapeMarkdown(text, { maskedLink: true }).replaceAll("@", "@\u200b");
const dollars = (amount: string | number) => `$${Number(amount).toLocaleString("en-US")}`;
const ends = (auction: PlayerAuction) => `Ends <t:${Math.floor(auction.ends_at.getTime() / 1000)}:R>`;
const listingLink = (auction: PlayerAuction, label: string) => `[${label}](${websiteUrl(`/auction?id=${encodeURIComponent(auction.id)}`)})`;
const assetName = ({ asset }: PlayerAuction) => `${plain(asset.name)}${asset.quantity > 1 ? ` ×${asset.quantity.toLocaleString("en-US")}` : ""}`;
const price = (auction: PlayerAuction) => auction.high_bid
    ? `Highest bid ${dollars(auction.high_bid)}` : `Starts at ${dollars(auction.starting_price)}, no bids`;

const storeButton = () => new ButtonBuilder().setLabel("Open the Auction House").setStyle(ButtonStyle.Link).setURL(websiteUrl("/store"));

async function browseView(userId: string, requestedPage: number) {
    let page = requestedPage;
    let rows = await listAuctions(page, pageSize);
    if (!rows.length && page > 0) {
        page = 0;
        rows = await listAuctions(page, pageSize);
    }
    const listings = rows.slice(0, pageSize);
    const hidden = await anonymousNames(listings.map(auction => auction.seller_id));
    const field = (auction: AuctionListing) => ({
        name: `#${auction.id} · ${plain(auction.title)}`,
        value: [
            `${assetName(auction)} · from ${plain(hidden.get(auction.seller_id) ?? auction.seller_name)}`,
            `${price(auction)} · next bid from ${dollars(minimumBid(auction))}`,
            `${ends(auction)} · ${listingLink(auction, "View and bid")}`,
        ].join("\n"),
    });
    const button = (action: "previous" | "next", label: string, disabled: boolean) => new ButtonBuilder()
        .setCustomId(`auction:${userId}:${page}:${action}`).setLabel(label).setStyle(ButtonStyle.Secondary).setDisabled(disabled);
    return {
        embeds: [new EmbedBuilder().setTitle("Auction House")
            .setDescription(listings.length ? `Page ${page + 1}` : "There are no auctions right now.")
            .addFields(listings.map(field))],
        components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
            button("previous", "Previous", page === 0),
            button("next", "Next", rows.length <= pageSize),
            storeButton(),
        )],
    };
}

async function mineView(userId: string) {
    const { listings, bids, claims } = await playerAuctions(userId);
    const section = (auctions: PlayerAuction[], empty: string, status: (auction: PlayerAuction) => string) => {
        if (!auctions.length) return empty;
        const lines = auctions.slice(0, shownPerSection).map(auction =>
            `${listingLink(auction, `#${auction.id}`)} ${assetName(auction)}\n${status(auction)} · ${ends(auction)}`);
        if (auctions.length > shownPerSection) lines.push(`…and ${auctions.length - shownPerSection} more`);
        return lines.join("\n");
    };
    const embed = new EmbedBuilder().setTitle("Your auctions").addFields(
        {
            name: "Your bids",
            value: section(bids, "You have no bids on active auctions.", auction => auction.high_bidder === userId
                ? `Winning at ${dollars(auction.high_bid!)}` : `**Outbid** · next bid from ${dollars(minimumBid(auction))}`),
        },
        { name: "Your listings", value: section(listings, "You have no active listings.", price) },
    );
    if (claims) embed.setDescription(`You have **${claims}** ${claims === 1 ? "asset" : "assets"} to claim in the Auction House.`);
    return { embeds: [embed], components: [new ActionRowBuilder<ButtonBuilder>().addComponents(storeButton())] };
}

export async function handleAuctionButton(interaction: ButtonInteraction): Promise<void> {
    const match = /^auction:(\d{1,20}):(\d{1,6}):(previous|next)$/.exec(interaction.customId);
    if (!match || match[1] !== interaction.user.id) {
        await interaction.reply({ content: "Run `/auction browse` to page through the auctions yourself.", flags: [MessageFlags.Ephemeral] });
        return;
    }
    await interaction.deferUpdate();
    const page = Number(match[2]) + (match[3] === "next" ? 1 : -1);
    await interaction.editReply(await browseView(interaction.user.id, Math.max(0, page)));
}

export default {
    devMode: false,
    data: new SlashCommandBuilder()
        .setName("auction")
        .setDescription("Browse the Auction House or check your own auctions.")
        .addSubcommand(subcommand => subcommand.setName("browse").setDescription("Browse the active auctions."))
        .addSubcommand(subcommand => subcommand.setName("mine").setDescription("Check your bids, listings and unclaimed assets."))
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        if (interaction.options.getSubcommand() === "mine") {
            await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
            await interaction.editReply(await mineView(interaction.user.id));
            return;
        }
        await interaction.deferReply();
        await interaction.editReply(await browseView(interaction.user.id, 0));
    },
};
