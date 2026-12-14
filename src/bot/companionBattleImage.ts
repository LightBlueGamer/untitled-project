import { readFileSync } from "node:fs";
import { createCanvas, Image, type SKRSContext2D } from "@napi-rs/canvas";
import { companionAnimationData } from "../resources/companionImages.js";
import type { CompanionGender } from "../resources/companions.js";

export interface BattleBoardMember {
    key?: string;
    gender?: CompanionGender;
    name: string;
    hp: number;
    maxHp: number;
    stamina: number;
}

export interface BattleBoardSide {
    name: string;
    label: string;
    active: BattleBoardMember;
    roster: ({ name: string; hp: number; maxHp: number } | null)[];
    activeSlot: number;
}

export interface BattleBoard {
    round: number;
    top: BattleBoardSide;
    bottom: BattleBoardSide;
    result: string | null;
    log: string[];
    maxStamina: number;
    status?: string[];
    prompt?: string;
}

const colors = {
    background: "#100e18", panel: "#1b1725", panel2: "#292034", gold: "#d7ad6a",
    goldLight: "#ffd986", text: "#f7f0e2", muted: "#b8adbd", line: "#514257",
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

function text(ctx: SKRSContext2D, value: string, x: number, y: number, font: string, color: string, width: number): void {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(value, x, y, width);
}

function meter(ctx: SKRSContext2D, x: number, y: number, label: string, value: number, max: number, start: string, end: string): void {
    text(ctx, `${label}  ${value} / ${max}`, x, y, "14px DejaVu Sans", colors.text, 170);
    const barX = x + 172;
    const width = 218;
    ctx.fillStyle = colors.line;
    ctx.beginPath();
    ctx.roundRect(barX, y - 5, width, 10, 5);
    ctx.fill();
    const fillWidth = Math.max(0, Math.min(1, max > 0 ? value / max : 0)) * width;
    if (fillWidth > 0) {
        const gradient = ctx.createLinearGradient(barX, y, barX + width, y);
        gradient.addColorStop(0, start);
        gradient.addColorStop(1, end);
        ctx.fillStyle = gradient;
        ctx.beginPath();
        ctx.roundRect(barX, y - 5, fillWidth, 10, Math.min(5, fillWidth / 2));
        ctx.fill();
    }
}

async function side(ctx: SKRSContext2D, sideData: BattleBoardSide, x: number, y: number, maxStamina: number): Promise<void> {
    box(ctx, x, y, 500, 273, colors.panel2);
    const artwork = sideData.active.key ? await companionAnimationData(sideData.active.key, "avif", sideData.active.gender) : undefined;
    if (artwork) {
        const image = new Image();
        image.src = typeof artwork.attachment === "string" ? readFileSync(artwork.attachment) : artwork.attachment;
        ctx.drawImage(image, x + 430, y + 8, 60, 60);
    }
    ctx.beginPath();
    ctx.arc(x + 37, y + 38, 22, 0, Math.PI * 2);
    ctx.fillStyle = colors.panel;
    ctx.fill();
    ctx.strokeStyle = colors.gold;
    ctx.stroke();
    text(ctx, sideData.name.charAt(0).toUpperCase() || "?", x + 29, y + 38, "bold 20px DejaVu Serif", colors.goldLight, 20);
    text(ctx, sideData.label.toUpperCase(), x + 72, y + 25, "bold 11px DejaVu Sans", colors.gold, 380);
    text(ctx, sideData.name, x + 72, y + 48, "bold 20px DejaVu Serif", colors.text, artwork ? 345 : 380);
    text(ctx, sideData.active.name, x + 20, y + 85, "bold 20px DejaVu Serif", colors.text, 455);
    meter(ctx, x + 20, y + 117, "HP", sideData.active.hp, sideData.active.maxHp, "#36854e", "#8fd08f");
    meter(ctx, x + 20, y + 143, "Stamina", sideData.active.stamina, maxStamina, "#b57835", "#ffd986");
    text(ctx, "TEAM", x + 20, y + 171, "bold 12px DejaVu Sans", colors.muted, 455);
    const slotWidth = 88;
    sideData.roster.forEach((member, slot) => {
        const slotX = x + 20 + slot * 92;
        box(ctx, slotX, y + 187, slotWidth, 64, colors.panel, 8);
        if (slot === sideData.activeSlot) {
            ctx.strokeStyle = colors.gold;
            ctx.strokeRect(slotX + 1, y + 188, slotWidth - 2, 62);
        }
        text(ctx, slot === sideData.activeSlot ? "Active" : member?.name ?? "???", slotX + 7, y + 207,
            "bold 11px DejaVu Sans", colors.text, slotWidth - 14);
        text(ctx, member ? `${member.hp}/${member.maxHp} HP` : "HP hidden", slotX + 7, y + 232,
            "11px DejaVu Sans", colors.muted, slotWidth - 14);
    });
}

export async function companionBattleImage(board: BattleBoard): Promise<Buffer> {
    const canvas = createCanvas(1200, 800);
    const ctx = canvas.getContext("2d");
    ctx.font = "14px DejaVu Sans";
    const logLines = board.log.flatMap(line => {
        const lines: string[] = [];
        let current = "";
        for (const word of line.split(/\s+/)) {
            const next = current ? `${current} ${word}` : word;
            if (current && ctx.measureText(next).width > 545) {
                lines.push(current);
                current = word;
            } else current = next;
        }
        if (current) lines.push(current);
        return lines;
    });
    const height = Math.max(800, 720 + logLines.length * 22);
    canvas.height = height;
    const gradient = ctx.createLinearGradient(0, 0, 1200, height);
    gradient.addColorStop(0, "#3b274d");
    gradient.addColorStop(0.5, "#181321");
    gradient.addColorStop(1, colors.background);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 1200, height);
    box(ctx, 22, 22, 1156, height - 44, colors.panel, 22);
    text(ctx, "COMPANION ARENA", 52, 53, "bold 13px DejaVu Sans", colors.gold, 500);
    text(ctx, board.result ?? `Round ${board.round}`, 52, 79, "bold 25px DejaVu Serif", colors.goldLight, 1050);
    await Promise.all([
        side(ctx, board.top, 52, 105, board.maxStamina),
        side(ctx, board.bottom, 648, 310, board.maxStamina),
    ]);
    if (board.status?.length) {
        box(ctx, 648, 105, 500, 160, colors.panel2);
        text(ctx, "BATTLE STATUS", 668, 132, "bold 12px DejaVu Sans", colors.gold, 460);
        board.status.forEach((line, index) => {
            text(ctx, line, 668, 160 + index * 27, "15px DejaVu Sans", colors.text, 460);
        });
    }
    box(ctx, 52, 610, 1096, height - 662, colors.panel2);
    text(ctx, board.result ? "BATTLE COMPLETE" : board.prompt ? "BATTLE COMMANDS" : "WHAT WILL", 76, 639, "bold 13px DejaVu Sans", colors.gold, 430);
    text(ctx, board.result ? board.result : board.prompt ?? `${board.bottom.active.name} do?`, 76, 673, "bold 24px DejaVu Serif", colors.text, 430);
    text(ctx, board.result ? "The battle has ended." : "Choose a move using the buttons below.", 76, 711, "15px DejaVu Sans", colors.muted, 430);
    text(ctx, "BATTLE LOG", 575, 637, "bold 12px DejaVu Sans", colors.gold, 540);
    logLines.forEach((line, index) => {
        text(ctx, line, 575, 662 + index * 22, "14px DejaVu Sans", colors.text, 545);
    });
    return canvas.toBuffer("image/png");
}
