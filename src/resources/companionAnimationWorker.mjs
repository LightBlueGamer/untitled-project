import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parentPort } from "node:worker_threads";
import { createCanvas, GifEncoder, Image } from "@napi-rs/canvas";

function drawSparkle(ctx, x, y, radius, opacity, color) {
    ctx.globalAlpha = opacity;
    const glow = ctx.createRadialGradient(x, y, 0, x, y, radius * 2);
    glow.addColorStop(0, color);
    glow.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(x - radius * 2, y - radius * 2, radius * 4, radius * 4);
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(x, y - radius);
    ctx.quadraticCurveTo(x + radius * 0.15, y - radius * 0.15, x + radius, y);
    ctx.quadraticCurveTo(x + radius * 0.15, y + radius * 0.15, x, y + radius);
    ctx.quadraticCurveTo(x - radius * 0.15, y + radius * 0.15, x - radius, y);
    ctx.quadraticCurveTo(x - radius * 0.15, y - radius * 0.15, x, y - radius);
    ctx.fill();
}

function drawVariantEffect(ctx, variant, width, height, phase) {
    if (variant === "silver") {
        const center = width * (-0.8 + 2.6 * phase);
        const shine = ctx.createLinearGradient(center - width * 0.35, 0, center + width * 0.35, height * 0.4);
        shine.addColorStop(0, "rgba(255,255,255,0)");
        shine.addColorStop(0.5, "rgba(245,252,255,0.65)");
        shine.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = shine;
        ctx.fillRect(0, 0, width, height);
    } else if (variant === "rainbow") {
        const rainbow = ctx.createLinearGradient(0, 0, width, height);
        for (let stop = 0; stop <= 6; stop++) {
            rainbow.addColorStop(stop / 6, `hsl(${(stop * 60 + phase * 360) % 360}, 90%, 65%)`);
        }
        ctx.globalAlpha = 0.32;
        ctx.fillStyle = rainbow;
        ctx.fillRect(0, 0, width, height);
    } else {
        const points = variant === "gold"
            ? [[0.28, 0.25], [0.72, 0.35], [0.48, 0.65], [0.77, 0.78]]
            : [[0.15, 0.18], [0.35, 0.15], [0.62, 0.2], [0.82, 0.29],
                [0.23, 0.36], [0.48, 0.33], [0.7, 0.47], [0.33, 0.57],
                [0.55, 0.61], [0.82, 0.68], [0.17, 0.76], [0.42, 0.82], [0.67, 0.84]];
        points.forEach(([x, y], index) => {
            const pulse = Math.pow((1 + Math.cos(2 * Math.PI * (phase + index / points.length))) / 2, 4);
            const radius = Math.min(width, height) * (variant === "gold" ? 0.075 : 0.035);
            drawSparkle(ctx, x * width, y * height, radius, pulse * 0.9,
                variant === "gold" ? "#ffde77" : index % 2 ? "#c9edff" : "#f7caff");
        });
    }
}

function variantFrames(source, variant) {
    const image = new Image();
    image.src = source;
    if (!image.width || !image.height) throw new Error("Invalid companion image dimensions");
    const scale = Math.min(1, 448 / Math.max(image.width, image.height));
    const canvas = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = "source-atop";
    const gradient = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
    const stops = {
        silver: ["#6e8399", "#f7fbff", "#8298ae"],
        gold: ["#ae7109", "#ffed99", "#d79919"],
        shimmering: ["#6f69df", "#e7ffff", "#e98fdc", "#8ce5ef"],
        rainbow: ["#f26b79", "#ffca62", "#93dc88", "#72c9ed", "#b992ef"],
    };
    const colors = stops[variant];
    colors.forEach((color, index) => gradient.addColorStop(index / (colors.length - 1), color));
    ctx.globalAlpha = variant === "rainbow" ? 0.42 : 0.35;
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const base = createCanvas(canvas.width, canvas.height);
    base.getContext("2d").drawImage(canvas, 0, 0);

    function* frames() {
        const count = 40;
        for (let frame = 0; frame < count; frame++) {
            ctx.globalAlpha = 1;
            ctx.globalCompositeOperation = "source-over";
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(base, 0, 0);
            ctx.globalCompositeOperation = "source-atop";
            drawVariantEffect(ctx, variant, canvas.width, canvas.height, frame / count);
            yield new Uint8Array(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
        }
    }

    return { width: canvas.width, height: canvas.height, frames: frames() };
}

function encodeGif(width, height, frames) {
    const encoder = new GifEncoder(width, height, { repeat: 0, quality: 10 });
    try {
        for (const rgba of frames) {
            for (let i = 3; i < rgba.length; i += 4) rgba[i] = rgba[i] < 128 ? 0 : 255;
            encoder.addFrame(rgba, width, height, { delay: 40 });
        }
        return encoder.finish();
    } finally {
        encoder.dispose();
    }
}

async function encodeFfmpeg(width, height, frames, format) {
    const input = Buffer.concat(Array.from(frames, frame =>
        Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength)));
    const directory = format !== "webp" ? await mkdtemp(join(tmpdir(), "companion-image-")) : undefined;
    const output = directory ? join(directory, `animation.${format}`) : "pipe:1";
    const options = format === "avif"
        ? ["-filter_complex", "[0:v]split[color][alpha];[alpha]alphaextract,setparams=colorspace=bt709:range=pc[mask]",
            "-map", "[color]", "-map", "[mask]",
            "-c:v", "libaom-av1", "-cpu-used", "8", "-crf:v:0", "25", "-crf:v:1", "0",
            "-color_range:v:1", "pc", "-threads", "2", "-loop", "0"]
        : format === "webp"
            ? ["-c:v", "libwebp_anim", "-lossless", "1", "-loop", "0", "-f", "webp"]
            : ["-c:v", "apng", "-plays", "0", "-f", "apng"];
    try {
        const data = await new Promise((resolve, reject) => {
            const child = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pixel_format", "rgba",
                "-video_size", `${width}x${height}`, "-framerate", "25", "-i", "pipe:0", ...options, output],
            { stdio: ["pipe", "pipe", "pipe"] });
            const chunks = [];
            const errors = [];
            let inputError;
            child.stdout.on("data", chunk => chunks.push(chunk));
            child.stderr.on("data", chunk => errors.push(chunk));
            child.on("error", reject);
            child.stdin.on("error", error => { inputError = error; });
            child.on("close", code => {
                if (code !== 0 || inputError) reject(new Error(
                    `Companion ${format} encoding failed: ${Buffer.concat(errors).toString().trim() || inputError?.message || `exit ${code}`}`));
                else resolve(Buffer.concat(chunks));
            });
            child.stdin.end(input);
        });
        return directory ? await readFile(output) : data;
    } finally {
        if (directory) await rm(directory, { recursive: true, force: true });
    }
}

async function encode(source, variant, format) {
    const { width, height, frames } = variantFrames(source, variant);
    return format === "gif" ? encodeGif(width, height, frames) : encodeFfmpeg(width, height, frames, format);
}

parentPort.on("message", async ({ id, source, variant, format }) => {
    try {
        const data = await encode(Buffer.from(source), variant, format);
        const output = Uint8Array.from(data);
        parentPort.postMessage({ id, data: output.buffer }, [output.buffer]);
    } catch (error) {
        parentPort.postMessage({ id, error: { message: error instanceof Error ? error.message : String(error) } });
    }
});
