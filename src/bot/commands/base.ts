import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, SlashCommandBuilder, StringSelectMenuBuilder,
    type ButtonInteraction, type ChatInputCommandInteraction, type StringSelectMenuInteraction,
} from "discord.js";
import { baseBuildings, BaseError, baseSlots, changeBaseFarm, getBase } from "../../game/base/baseStorage.js";
import { farmFields, farmSeeds, isSeedKey } from "../../game/base/baseFarm.js";
import { websiteUrl } from "../website.js";

const amount = (value: number) => value.toLocaleString("en-US");
const countdown = (time: string) => `<t:${Math.floor(new Date(time).getTime() / 1000)}:R>`;

const growth = (minutes: number) => minutes < 60 ? `${minutes} minutes` : minutes === 60 ? "1 hour" : `${minutes / 60} hours`;

const seedOptions = Object.entries(farmSeeds).map(([value, seed]) => ({
    value, label: `${seed.name} · $${amount(seed.cost)}`,
    description: `Ready in ${growth(seed.minutes)} · ${seed.minFeed === seed.maxFeed ? seed.minFeed : `${seed.minFeed}-${seed.maxFeed}`} feed`,
}));

function baseView({ base, breeding, buildings, farm, limits, serverNow }: Awaited<ReturnType<typeof getBase>>, notice = "") {
    const now = new Date(serverNow).getTime();
    const built = (kind: string) => buildings.some(building => building.kind === kind && building.complete);
    const eggs = breeding.eggs.map(egg => new Date(egg.readyAt).getTime() <= now
        ? `**${egg.name}** is ready, but your base has no companion space` : `${egg.name} hatches ${countdown(egg.readyAt)}`);
    const crops = farm.fields.map(field => field.ready
        ? `**${field.name}** is ready to harvest` : `${field.name} is ready ${countdown(field.readyAt)}`);
    const structures = buildings.map(building => building.complete
        ? baseBuildings[building.kind].name : `${baseBuildings[building.kind].name} finishes ${countdown(building.readyAt)}`);
    const itemCount = base.items.reduce((total, item) => total + item.quantity, 0);
    const buttons = new ActionRowBuilder<ButtonBuilder>();
    if (built("farm")) buttons.addComponents(new ButtonBuilder().setCustomId("base:harvest").setLabel("Harvest ready crops")
        .setStyle(ButtonStyle.Success).setDisabled(!farm.fields.some(field => field.ready)));
    buttons.addComponents(new ButtonBuilder().setLabel("Manage your base").setStyle(ButtonStyle.Link).setURL(websiteUrl("/profile?tab=base")));
    const freeFields = farmFields - farm.fields.length;
    const planting = built("farm") && freeFields > 0 ? [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId(`base:plant:${now}`)
            .setPlaceholder(`Plant a seed, paid from your vault (${freeFields} ${freeFields === 1 ? "field" : "fields"} free)`)
            .addOptions(seedOptions),
    )] : [];
    return {
        content: notice,
        embeds: [new EmbedBuilder().setTitle("Your base").addFields(
            { name: "Eggs", value: eggs.join("\n") || (built("hatchery") ? "No eggs incubating." : "Build a Hatchery to breed companions.") },
            { name: "Farm", value: crops.join("\n") || (built("farm") ? "Nothing planted." : "Build a Farm to grow Companion Feed.") },
            { name: `Buildings (${buildings.length}/${baseSlots})`, value: structures.join("\n") || "Nothing built yet." },
            {
                name: "Storage",
                value: [
                    `Money: $${amount(base.money)} / $${amount(limits.money)}`,
                    `Items: ${amount(itemCount)} / ${amount(limits.items)}`,
                    `Companions: ${base.companions.length} / ${limits.companions}`,
                    `Companion Feed: ${amount(farm.feed)}`,
                ].join("\n"),
            },
        )],
        components: [...planting, buttons],
    };
}

async function workFarm(userId: string, seed?: string): Promise<string> {
    try {
        const { feed } = await changeBaseFarm(userId, seed === undefined ? "harvest" : "plant", seed);
        return isSeedKey(seed) ? `Planted a **${farmSeeds[seed].name}** for $${amount(farmSeeds[seed].cost)} from your vault.`
            : `Harvested **${amount(feed ?? 0)}** Companion Feed.`;
    } catch (error) {
        if (!(error instanceof BaseError)) throw error;
        return error.message;
    }
}

export async function handleBaseComponent(interaction: ButtonInteraction | StringSelectMenuInteraction): Promise<void> {
    const seed = interaction.isStringSelectMenu() && interaction.customId.startsWith("base:plant:") ? interaction.values[0] : undefined;
    if (seed === undefined && interaction.customId !== "base:harvest") {
        await interaction.reply({ content: "Run `/base` to open your base again.", flags: [MessageFlags.Ephemeral] });
        return;
    }
    await interaction.update({ components: [] });
    const notice = await workFarm(interaction.user.id, seed);
    await interaction.editReply(baseView(await getBase(interaction.user.id), notice));
}

export default {
    devMode: false,
    data: new SlashCommandBuilder()
        .setName("base")
        .setDescription("Privately check your base, harvest crops and plant seeds.")
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        try {
            await interaction.editReply(baseView(await getBase(interaction.user.id)));
        } catch (error) {
            if (!(error instanceof BaseError) || error.status !== 404) throw error;
            await interaction.editReply("You do not have a base yet. Run `/profile` to start playing.");
        }
    },
};
