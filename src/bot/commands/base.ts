import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, SlashCommandBuilder,
    type ChatInputCommandInteraction,
} from "discord.js";
import { baseBuildings, BaseError, baseSlots, getBase } from "../../game/base/baseStorage.js";
import { websiteUrl } from "../website.js";

const amount = (value: number) => value.toLocaleString("en-US");
const countdown = (time: string) => `<t:${Math.floor(new Date(time).getTime() / 1000)}:R>`;

function baseView({ base, breeding, buildings, farm, limits, serverNow }: Awaited<ReturnType<typeof getBase>>) {
    const now = new Date(serverNow).getTime();
    const built = (kind: string) => buildings.some(building => building.kind === kind && building.complete);
    const eggs = breeding.eggs.map(egg => new Date(egg.readyAt).getTime() <= now
        ? `**${egg.name}** is ready, but your base has no companion space` : `${egg.name} hatches ${countdown(egg.readyAt)}`);
    const crops = farm.fields.map(field => field.ready
        ? `**${field.name}** is ready to harvest` : `${field.name} is ready ${countdown(field.readyAt)}`);
    const structures = buildings.map(building => building.complete
        ? baseBuildings[building.kind].name : `${baseBuildings[building.kind].name} finishes ${countdown(building.readyAt)}`);
    const itemCount = base.items.reduce((total, item) => total + item.quantity, 0);
    return {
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
        components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setLabel("Manage your base").setStyle(ButtonStyle.Link).setURL(websiteUrl("/profile?tab=base")),
        )],
    };
}

export default {
    devMode: false,
    data: new SlashCommandBuilder()
        .setName("base")
        .setDescription("Privately check your base's eggs, crops, buildings and storage.")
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
