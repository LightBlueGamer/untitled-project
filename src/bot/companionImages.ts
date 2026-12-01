import { AttachmentBuilder, EmbedBuilder } from "discord.js";
import { companionAnimationData } from "../resources/companionImages.js";
import type { CompanionGender } from "../resources/companions.js";

export async function companionImageFiles(key: string, gender?: CompanionGender) {
    const image = await companionAnimationData(key, "avif", gender);
    return image ? [new AttachmentBuilder(image.attachment, { name: `companion.${image.extension}` })] : [];
}

export async function companionImageEmbeds(embed: EmbedBuilder, entries: readonly { key: string; name: string; gender?: CompanionGender }[]) {
    const embeds = [embed];
    const files: AttachmentBuilder[] = [];
    for (const entry of entries) {
        const image = await companionAnimationData(entry.key, "avif", entry.gender);
        if (!image) continue;
        const filename = `companion-${files.length}.${image.extension}`;
        files.push(new AttachmentBuilder(image.attachment, { name: filename }));
        if (files.length === 1) {
            embed.setThumbnail(`attachment://${filename}`);
            const footer = embed.data.footer?.text;
            embed.setFooter({ text: `${footer ? `${footer} · ` : ""}Image: ${entry.name}` });
        } else {
            embeds.push(new EmbedBuilder().setTitle(entry.name).setThumbnail(`attachment://${filename}`));
        }
    }
    return { embeds, files };
}
