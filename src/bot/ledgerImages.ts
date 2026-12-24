import { readFileSync } from "node:fs";
import { createCanvas, GifEncoder, Image, type SKRSContext2D } from "@napi-rs/canvas";
import type Player from "../classes/Player.js";
import type { LeaderboardEntry } from "../game/players/rankings.js";
import type { ProfileBadges } from "../game/players/profileBadges.js";
import { companionImage } from "../resources/companionImages.js";
import { getCompanion, type CompanionGender } from "../resources/companions.js";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const artistBadgePath = resolve(dirname(fileURLToPath(import.meta.url)), "../../src/resources/badges/Artist_Badge.png");
const developerBadgePath = resolve(dirname(fileURLToPath(import.meta.url)), "../../src/resources/badges/Developer_Badge.png");
const moneyBadgePaths = [
    resolve(dirname(fileURLToPath(import.meta.url)), "../../src/resources/badges/first_money.png"),
    resolve(dirname(fileURLToPath(import.meta.url)), "../../src/resources/badges/second_money.png"),
    resolve(dirname(fileURLToPath(import.meta.url)), "../../src/resources/badges/third_money.png"),
];
const xpBadgePaths = [
    resolve(dirname(fileURLToPath(import.meta.url)), "../../src/resources/badges/first_xp.png"),
    resolve(dirname(fileURLToPath(import.meta.url)), "../../src/resources/badges/second_xp.png"),
    resolve(dirname(fileURLToPath(import.meta.url)), "../../src/resources/badges/third_xp.png"),
];

const colors = {
    background: "#100e18",
    panel: "#1b1725",
    panel2: "#241d30",
    gold: "#e8b85c",
    goldLight: "#ffd986",
    text: "#f7f0e2",
    muted: "#b8adbd",
    line: "#463753",
};

function box(ctx: SKRSContext2D, x: number, y: number, width: number, height: number, fill: string, radius = 16): void {
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, radius);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = colors.line;
    ctx.lineWidth = 1;
    ctx.stroke();
}

function text(ctx: SKRSContext2D, value: string, x: number, y: number, font: string, color: string, maxWidth: number): void {
    ctx.fillStyle = color;
    ctx.font = font;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(value, x, y, maxWidth);
}

function profileText(ctx: SKRSContext2D, value: string, x: number, y: number, font: string, color: string,
    maxWidth: number, adaptive: boolean, align: "left" | "right" = "left"): void {
    if (!adaptive && align === "left") {
        text(ctx, value, x, y, font, color, maxWidth);
        return;
    }
    ctx.save();
    ctx.font = font;
    ctx.textAlign = align;
    ctx.textBaseline = "middle";
    if (adaptive) {
        const metrics = ctx.measureText(value);
        const width = Math.max(1, Math.ceil(Math.min(metrics.width, maxWidth)));
        const height = Math.max(1, Math.ceil(metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent));
        const left = Math.max(0, Math.floor(align === "right" ? x - width : x));
        const top = Math.max(0, Math.floor(y - height / 2));
        const areaWidth = Math.min(width, ctx.canvas.width - left);
        const areaHeight = Math.min(height, ctx.canvas.height - top);
        const data = ctx.getImageData(left, top, areaWidth, areaHeight).data;
        let luminance = 0;
        let count = 0;
        const linear = (value: number) => {
            const channel = value / 255;
            return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        };
        for (let i = 0; i < data.length; i += 16) {
            luminance += 0.2126 * linear(data[i]) + 0.7152 * linear(data[i + 1]) + 0.0722 * linear(data[i + 2]);
            count++;
        }
        const lightText = luminance / count < 0.179;
        ctx.fillStyle = lightText ? "#ffffff" : "#000000";
        ctx.strokeStyle = lightText ? "#000000" : "#ffffff";
        ctx.lineWidth = 3;
        ctx.lineJoin = "round";
        ctx.strokeText(value, x, y, maxWidth);
    } else {
        ctx.fillStyle = color;
    }
    ctx.fillText(value, x, y, maxWidth);
    ctx.restore();
}

function background(ctx: SKRSContext2D, width: number, height: number): void {
    const gradient = ctx.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, "#3b274d");
    gradient.addColorStop(0.45, "#181321");
    gradient.addColorStop(1, colors.background);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
    box(ctx, 22, 22, width - 44, height - 44, colors.panel, 22);
}

function heading(ctx: SKRSContext2D, eyebrow: string, title: string, subtitle: string): void {
    text(ctx, eyebrow, 56, 64, "bold 15px DejaVu Sans", colors.gold, 970);
    text(ctx, title, 56, 108, "bold 38px DejaVu Serif", colors.goldLight, 970);
    text(ctx, subtitle, 56, 147, "17px DejaVu Sans", colors.muted, 970);
}

function format(value: number): string {
    return value.toLocaleString("en-US");
}

export function profileXpPercent(experience: number, required: number): number {
    return required > 0 ? Math.max(0, Math.min(100, experience / required * 100)) : 0;
}

export interface ProfileCompanion {
    key: string;
    gender?: CompanionGender;
    nickname?: string | null;
}

export function profileImage(player: Player, companions: readonly ProfileCompanion[] = [], artwork?: Buffer | null,
    badges?: ProfileBadges): Buffer {
    const canvas = createCanvas(1100, 500);
    const ctx = canvas.getContext("2d");
    ctx.beginPath();
    ctx.roundRect(2, 2, canvas.width - 4, canvas.height - 4, 22);
    ctx.fillStyle = colors.panel;
    ctx.fill();
    if (artwork) {
        const image = new Image();
        image.src = artwork;
        ctx.save();
        ctx.clip();
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        ctx.restore();
    }
    ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
    ctx.lineWidth = 1;
    ctx.stroke();
    const adaptive = Boolean(artwork);
    const badgeIcons = [
        ...(badges?.developer ? [{ symbol: "", color: "#b989ed", image: developerBadgePath }] : []),
        ...(badges?.artist ? [{ symbol: "", color: "#e783b4", image: artistBadgePath }] : []),
        ...(badges?.moneyRank ? [{ symbol: "", color: "#d8ad4c", image: moneyBadgePaths[badges.moneyRank - 1] }] : []),
        ...(badges?.xpRank ? [{ symbol: "", color: "#d8ad4c", image: xpBadgePaths[badges.xpRank - 1] }] : []),
    ];
    badgeIcons.forEach(({ symbol, color, image: imagePath }, index) => {
        const x = 1026 - (badgeIcons.length - 1 - index) * 44;
        ctx.beginPath();
        ctx.arc(x, 88, 18, 0, Math.PI * 2);
        ctx.fillStyle = colors.panel;
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.stroke();
        if (imagePath) {
            const image = new Image();
            image.src = readFileSync(imagePath);
            ctx.save();
            ctx.beginPath();
            ctx.arc(x, 88, 18, 0, Math.PI * 2);
            ctx.clip();
            ctx.drawImage(image, x - 18, 70, 36, 36);
            ctx.restore();
            return;
        }
        ctx.fillStyle = color;
        ctx.font = "bold 16px DejaVu Sans";
        ctx.textAlign = "left";
        ctx.textBaseline = "alphabetic";
        const metrics = ctx.measureText(symbol);
        ctx.fillText(symbol, x - (metrics.actualBoundingBoxRight - metrics.actualBoundingBoxLeft) / 2,
            88 + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2);
    });
    profileText(ctx, player.name, 56, 88, "bold 38px DejaVu Serif", colors.goldLight,
        badgeIcons.length ? 926 - badgeIcons.length * 44 : 970, adaptive);
    profileText(ctx, `Prestige ${format(player.prestigeLevel)}  ·  Level ${format(player.level)}  ·  $${format(player.balance)}`,
        56, 128, "20px DejaVu Sans", colors.muted, 970, adaptive);

    ctx.save();
    if (adaptive) {
        ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
        ctx.shadowBlur = 14;
        ctx.shadowOffsetY = 4;
    }
    box(ctx, 55, 184, 990, 150, adaptive ? "rgba(27, 23, 37, 0.28)" : colors.panel2);
    ctx.restore();
    profileText(ctx, "LEVEL PROGRESS", 80, 216, "bold 18px DejaVu Sans", colors.gold, 400, adaptive);
    const required = player.xpForNextLevel(player.level);
    const progress = profileXpPercent(player.experience, required);
    profileText(ctx, `${format(player.experience)} / ${format(required)} XP`, 80, 250, "bold 25px DejaVu Serif", colors.text, 750, adaptive);
    profileText(ctx, `${progress.toFixed(1)}%`, 1020, 250, "bold 22px DejaVu Sans", colors.goldLight, 160, adaptive, "right");
    profileText(ctx, "EQUIPPED COMPANIONS", 56, 370, "bold 17px DejaVu Sans", colors.gold, 970, adaptive);
    if (companions.length) {
        companions.forEach((companion, index) => {
            const x = 56 + index * 330;
            const artwork = companionImage(companion.key, companion.gender);
            if (artwork) {
                const image = new Image();
                image.src = readFileSync(artwork.path);
                ctx.save();
                ctx.beginPath();
                ctx.roundRect(x, 392, 90, 90, 12);
                ctx.clip();
                const scale = Math.min(90 / image.width, 90 / image.height);
                const width = image.width * scale;
                const height = image.height * scale;
                ctx.drawImage(image, x + (90 - width) / 2, 392 + (90 - height) / 2, width, height);
                ctx.restore();
            }
            const name = getCompanion(companion.key)?.name ?? companion.key;
            const labelX = x + (artwork ? 105 : 0);
            const labelWidth = artwork ? 210 : 315;
            profileText(ctx, companion.nickname || name, labelX, 424, "bold 20px DejaVu Serif", colors.text, labelWidth, adaptive);
            if (companion.nickname) profileText(ctx, name, labelX, 451, "17px DejaVu Sans", colors.muted, labelWidth, adaptive);
        });
    } else {
        profileText(ctx, "No companions equipped.", 56, 424, "20px DejaVu Sans", colors.muted, 970, adaptive);
    }

    const bar = createCanvas(940, 20);
    const barContext = bar.getContext("2d");
    const encoder = new GifEncoder(canvas.width, canvas.height, { repeat: 0, quality: 10 });
    try {
        for (let frame = 0; frame < 24; frame++) {
            barContext.clearRect(0, 0, bar.width, bar.height);
            barContext.fillStyle = colors.background;
            barContext.beginPath();
            barContext.roundRect(0, 0, bar.width, bar.height, 10);
            barContext.fill();
            if (progress > 0) {
                const width = bar.width * progress / 100;
                barContext.save();
                barContext.beginPath();
                barContext.roundRect(0, 0, width, bar.height, Math.min(10, width / 2));
                barContext.clip();
                barContext.fillStyle = colors.gold;
                barContext.fillRect(0, 0, width, bar.height);
                const center = -100 + (width + 200) * frame / 24;
                const shimmer = barContext.createLinearGradient(center - 100, 0, center + 100, 0);
                shimmer.addColorStop(0, "rgba(255, 255, 255, 0)");
                shimmer.addColorStop(0.5, "rgba(255, 255, 255, 0.35)");
                shimmer.addColorStop(1, "rgba(255, 255, 255, 0)");
                barContext.fillStyle = shimmer;
                barContext.fillRect(0, 0, width, bar.height);
                barContext.restore();
            }
            if (frame === 0) {
                ctx.drawImage(bar, 80, 286);
                const pixels = new Uint8Array(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
                for (let i = 3; i < pixels.length; i += 4) pixels[i] = pixels[i] < 128 ? 0 : 255;
                encoder.addFrame(pixels, canvas.width, canvas.height, { delay: 125 });
            } else {
                encoder.addFrame(new Uint8Array(barContext.getImageData(0, 0, bar.width, bar.height).data), bar.width, bar.height,
                    { left: 80, top: 286, delay: 125 });
            }
        }
        return encoder.finish();
    } finally {
        encoder.dispose();
    }
}

export function leaderboardImage(players: readonly LeaderboardEntry[], firstRank: number, page: number, pages: number, userId: string): Buffer {
    const canvas = createCanvas(1100, 1050);
    const ctx = canvas.getContext("2d");
    background(ctx, canvas.width, canvas.height);
    heading(ctx, "PRESTIGIOUS LEDGER  ·  GLOBAL RANKINGS", "The Leaderboard", `Page ${format(page + 1)} of ${format(pages)}  ·  Ranked by prestige, level, XP and balance`);
    const columns = [
        [66, "RANK"], [160, "ADVENTURER"], [520, "PRESTIGE"], [660, "LEVEL"], [770, "XP"], [930, "BALANCE"],
    ] as const;
    for (const [x, label] of columns) text(ctx, label, x, 190, "bold 12px DejaVu Sans", colors.muted, 135);

    players.forEach((player, index) => {
        const y = 214 + index * 70;
        box(ctx, 54, y, 992, 60, player.id === userId ? "#3d3043" : colors.panel2, 10);
        text(ctx, `#${format(firstRank + index)}`, 68, y + 30, "bold 18px DejaVu Sans", colors.gold, 78);
        text(ctx, player.name, 160, y + 30, "bold 19px DejaVu Serif", colors.text, 340);
        text(ctx, format(player.prestigeLevel), 520, y + 30, "18px DejaVu Sans", colors.text, 120);
        text(ctx, format(player.level), 660, y + 30, "18px DejaVu Sans", colors.text, 90);
        text(ctx, format(player.experience), 770, y + 30, "18px DejaVu Sans", colors.text, 140);
        text(ctx, `$${format(player.balance)}`, 930, y + 30, "18px DejaVu Sans", colors.goldLight, 100);
    });
    if (!players.length) text(ctx, "No adventurers on the leaderboard yet.", 75, 265, "22px DejaVu Serif", colors.muted, 900);
    text(ctx, "THE LEDGER  ·  YOUR ROW IS HIGHLIGHTED", 56, 996, "bold 12px DejaVu Sans", colors.muted, 970);
    return canvas.toBuffer("image/png");
}
