import { createCanvas, type SKRSContext2D } from "@napi-rs/canvas";
import type Player from "../classes/Player.js";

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

export function profileImage(player: Player): Buffer {
    const canvas = createCanvas(1100, 570);
    const ctx = canvas.getContext("2d");
    background(ctx, canvas.width, canvas.height);
    heading(ctx, "PRESTIGIOUS LEDGER  ·  ADVENTURER PROFILE", player.name, `Prestige ${format(player.prestigeLevel)}  ·  Level ${format(player.level)}`);

    box(ctx, 55, 184, 990, 150, colors.panel2);
    text(ctx, "LEVEL PROGRESS", 80, 216, "bold 15px DejaVu Sans", colors.gold, 400);
    const required = player.xpForNextLevel(player.level);
    text(ctx, `${format(player.experience)} / ${format(required)} XP`, 80, 250, "bold 25px DejaVu Serif", colors.text, 930);
    ctx.fillStyle = colors.background;
    ctx.beginPath();
    ctx.roundRect(80, 286, 940, 20, 10);
    ctx.fill();
    const progress = Math.max(0, Math.min(1, player.experience / required));
    if (progress > 0) {
        ctx.fillStyle = colors.gold;
        ctx.beginPath();
        ctx.roundRect(80, 286, 940 * progress, 20, Math.min(10, 470 * progress));
        ctx.fill();
    }

    const stats: [string, string][] = [
        ["PRESTIGE", format(player.prestigeLevel)],
        ["LEVEL", format(player.level)],
        ["SKILL POINTS", format(player.skillPoints)],
        ["BALANCE", `$${format(player.balance)}`],
    ];
    stats.forEach(([label, value], index) => {
        const x = 55 + index * 250;
        box(ctx, x, 360, 240, 136, colors.panel2);
        text(ctx, label, x + 20, 400, "bold 13px DejaVu Sans", colors.muted, 200);
        text(ctx, value, x + 20, 451, "bold 27px DejaVu Serif", colors.goldLight, 200);
    });
    text(ctx, "YOUR ADVENTURE, AT A GLANCE", 56, 526, "bold 12px DejaVu Sans", colors.muted, 970);
    return canvas.toBuffer("image/png");
}

export function leaderboardImage(players: readonly Player[], firstRank: number, page: number, pages: number, userId: string): Buffer {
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
