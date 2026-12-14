import { readFileSync } from "node:fs";
import { createCanvas, Image, type SKRSContext2D } from "@napi-rs/canvas";
import { AttachmentBuilder } from "discord.js";
import { companionAnimationData } from "../resources/companionImages.js";
import type { CompanionGender } from "../resources/companions.js";

export interface CompanionCard {
    key: string;
    gender?: CompanionGender;
    pregnant?: boolean;
    title: string;
    meta?: string;
    stats?: string;
    description?: string;
}

const colors = { background: "#100e18", panel: "#1b1725", line: "#514257", gold: "#ffd986", text: "#f7f0e2", muted: "#b8adbd", stats: "#d7ad6a" };
const width = 640;
const padding = 12;
const portrait = 150;
const cardHeight = 210;
const textX = portrait + 36;

async function artwork(card: CompanionCard): Promise<Image | undefined> {
    let data = card.pregnant && card.gender === "F"
        ? await companionAnimationData(card.key, "avif", "F", true)
        : undefined;
    data ??= await companionAnimationData(card.key, "avif", card.gender);
    if (!data) return undefined;
    const image = new Image();
    image.src = typeof data.attachment === "string" ? readFileSync(data.attachment) : data.attachment;
    return image;
}

function wrap(ctx: SKRSContext2D, value: string, maxWidth: number, maxLines: number): string[] {
    const lines: string[] = [];
    let current = "";
    for (const word of value.split(/\s+/).filter(Boolean)) {
        const next = current ? `${current} ${word}` : word;
        if (current && ctx.measureText(next).width > maxWidth) {
            lines.push(current);
            current = word;
        } else current = next;
    }
    if (current) lines.push(current);
    if (lines.length > maxLines) {
        lines.length = maxLines;
        lines[maxLines - 1] = `${lines[maxLines - 1].replace(/\s*\S*$/, "")}…`;
    }
    return lines;
}

export async function companionCardsImage(cards: readonly CompanionCard[]): Promise<Buffer> {
    const canvas = createCanvas(width, padding + cards.length * (cardHeight + padding));
    const ctx = canvas.getContext("2d");
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    const images = await Promise.all(cards.map(artwork));
    cards.forEach((card, index) => {
        const y = padding + index * (cardHeight + padding);
        ctx.beginPath();
        ctx.roundRect(padding, y, width - padding * 2, cardHeight, 14);
        ctx.fillStyle = colors.panel;
        ctx.fill();
        ctx.strokeStyle = colors.line;
        ctx.lineWidth = 1;
        ctx.stroke();
        const image = images[index];
        if (image) {
            const scale = Math.min(portrait / image.width, portrait / image.height);
            ctx.drawImage(image, padding + 8 + (portrait - image.width * scale) / 2, y + 8 + (portrait - image.height * scale) / 2,
                image.width * scale, image.height * scale);
        }
        const textWidth = width - textX - padding - 14;
        let line = y + 14;
        ctx.font = "bold 32px sans-serif";
        ctx.fillStyle = colors.text;
        ctx.fillText(card.title, textX, line, textWidth);
        line += 40;
        if (card.meta) {
            ctx.font = "22px sans-serif";
            ctx.fillStyle = colors.gold;
            ctx.fillText(card.meta, textX, line, textWidth);
            line += 30;
        }
        if (card.stats) {
            ctx.font = "bold 22px sans-serif";
            ctx.fillStyle = colors.stats;
            const parts = card.stats.split(" · ");
            const rows = [parts.slice(0, 3).join(" · "), parts.slice(3).join(" · ")].filter(Boolean);
            for (const text of rows) {
                ctx.fillText(text, textX, line, textWidth);
                line += 28;
            }
            line += 4;
        }
        if (card.description) {
            ctx.font = "20px sans-serif";
            ctx.fillStyle = colors.muted;
            const room = Math.max(1, Math.floor((y + cardHeight - 8 - line) / 25));
            for (const text of wrap(ctx, card.description, textWidth, room)) {
                ctx.fillText(text, textX, line, textWidth);
                line += 25;
            }
        }
    });
    return canvas.toBuffer("image/png");
}

export async function companionCardsFiles(cards: readonly CompanionCard[]) {
    return cards.length ? [new AttachmentBuilder(await companionCardsImage(cards), { name: "companions.png" })] : [];
}
