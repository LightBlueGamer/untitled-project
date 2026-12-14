import { readFileSync } from "node:fs";
import { createCanvas, Image } from "@napi-rs/canvas";
import { AttachmentBuilder, EmbedBuilder } from "discord.js";
import { companionAnimationData } from "../resources/companionImages.js";
import type { CompanionGender } from "../resources/companions.js";

export async function companionImageFiles(key: string, gender?: CompanionGender) {
    const image = await companionAnimationData(key, "avif", gender);
    return image ? [new AttachmentBuilder(image.attachment, { name: `companion.${image.extension}` })] : [];
}

const cellWidth = 150;
const cellHeight = 160;
const sheetColumns = 3;

async function companionSheet(entries: readonly { key: string; name: string; gender?: CompanionGender }[]): Promise<Buffer | undefined> {
    const cells = (await Promise.all(entries.map(async entry => {
        const artwork = await companionAnimationData(entry.key, "avif", entry.gender);
        if (!artwork) return undefined;
        const image = new Image();
        image.src = typeof artwork.attachment === "string" ? readFileSync(artwork.attachment) : artwork.attachment;
        return { name: entry.name, image };
    }))).filter((cell): cell is { name: string; image: Image } => cell !== undefined);
    if (!cells.length) return undefined;
    const columns = Math.min(sheetColumns, cells.length);
    const canvas = createCanvas(columns * cellWidth, Math.ceil(cells.length / columns) * cellHeight);
    const ctx = canvas.getContext("2d");
    ctx.textAlign = "center";
    ctx.font = "bold 15px sans-serif";
    cells.forEach(({ name, image }, index) => {
        const x = (index % columns) * cellWidth;
        const y = Math.floor(index / columns) * cellHeight;
        const size = 110;
        const scale = Math.min(size / image.width, size / image.height);
        const width = image.width * scale;
        const height = image.height * scale;
        ctx.drawImage(image, x + (cellWidth - width) / 2, y + 6 + (size - height) / 2, width, height);
        ctx.fillStyle = "#f2f2f2";
        ctx.fillText(name.length > 18 ? `${name.slice(0, 17)}…` : name, x + cellWidth / 2, y + size + 30, cellWidth - 10);
    });
    return canvas.toBuffer("image/png");
}

export async function companionImageEmbeds(embed: EmbedBuilder, entries: readonly { key: string; name: string; gender?: CompanionGender }[]) {
    if (entries.length > 1) {
        const sheet = await companionSheet(entries);
        if (sheet) {
            embed.setImage("attachment://companions.png");
            return { embeds: [embed], files: [new AttachmentBuilder(sheet, { name: "companions.png" })] };
        }
        return { embeds: [embed], files: [] as AttachmentBuilder[] };
    }
    const embeds = [embed];
    const files: AttachmentBuilder[] = [];
    for (const entry of entries) {
        const image = await companionAnimationData(entry.key, "avif", entry.gender);
        if (!image) continue;
        const filename = `companion-${files.length}.${image.extension}`;
        files.push(new AttachmentBuilder(image.attachment, { name: filename }));
        embed.setThumbnail(`attachment://${filename}`);
        const footer = embed.data.footer?.text;
        embed.setFooter({ text: `${footer ? `${footer} · ` : ""}Image: ${entry.name}` });
    }
    return { embeds, files };
}
