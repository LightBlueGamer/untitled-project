import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, GifEncoder, Image, type SKRSContext2D } from "@napi-rs/canvas";
import { companionIdentity, companions, getCompanion, type CompanionGender, type CompanionVariant } from "./companions.js";

const imageDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "../../src/resources/companion-images");
const thumbnailDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "../../dist/companion-thumbnails");
const extensions = ["png", "jpg", "jpeg", "webp", "gif"] as const;
const variantCache = new Map<string, { baseKey: string; signature: string; data: Buffer }>();
export interface StoredCompanionImage {
    data: Buffer;
    extension: string;
}
const storedImages = new Map<string, StoredCompanionImage>();
type ThumbnailSize = 104 | 288;
const thumbnailCache = new Map<string, { key: string; signature: string; data: Promise<StoredCompanionImage> }>();
const originalNames = new Map(Object.entries(companions).map(([key, companion]) => [key, companion.name]));
const storedImageKey = (key: string, appearance: "default" | "male" | "pregnant") => `${key}:${appearance}`;

export function setStoredCompanionImage(
    key: string,
    appearance: "default" | "male" | "pregnant",
    image: StoredCompanionImage | null,
): void {
    const cacheKey = storedImageKey(key, appearance);
    const previous = storedImages.get(cacheKey);
    if (previous?.extension === image?.extension && (!previous || !image || previous.data.equals(image.data))) return;
    if (image) storedImages.set(cacheKey, { data: Buffer.from(image.data), extension: image.extension });
    else storedImages.delete(cacheKey);
    for (const [cacheEntry, cached] of thumbnailCache) {
        if (cached.key === key) thumbnailCache.delete(cacheEntry);
    }
    for (const [cacheEntry, cached] of variantCache) {
        if (cached.baseKey === key) variantCache.delete(cacheEntry);
    }
    for (const [cacheEntry, cached] of animationCache) {
        if (cached.baseKey === key) animationCache.delete(cacheEntry);
    }
}
type AnimationFormat = "avif" | "webp" | "apng" | "gif";
const animationCache = new Map<string, { baseKey: string; signature: string; data: Promise<Buffer> }>();
let activeEncoders = 0;
const encoderQueue: (() => void)[] = [];

async function withEncoder<T>(work: () => Promise<T>): Promise<T> {
    if (activeEncoders >= 2) await new Promise<void>(resolve => encoderQueue.push(resolve));
    else activeEncoders++;
    try {
        return await work();
    } finally {
        const next = encoderQueue.shift();
        if (next) next();
        else activeEncoders--;
    }
}

export function companionThumbnailFilename(source: Buffer, size: ThumbnailSize = 104): string {
    const hash = createHash("sha256").update(source).digest("hex");
    return `${hash}${size === 104 ? "" : `-${size}`}.webp`;
}

export async function renderCompanionThumbnail(source: Buffer, extension: string, size: ThumbnailSize = 104): Promise<StoredCompanionImage> {
    if (extension === "gif" || extension === "webp" || (extension === "png" && source.includes(Buffer.from("acTL")))) {
        return { data: source, extension };
    }
    return withEncoder(async () => {
        const result = await new Promise<Buffer>((resolve, reject) => {
            const child = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-threads", "1",
                "-i", "pipe:0", "-vf", `scale=w='min(${size},iw)':h='min(${size},ih)':force_original_aspect_ratio=decrease`,
                "-frames:v", "1", "-c:v", "libwebp", "-quality", "85", "-f", "webp", "pipe:1"],
            { stdio: ["pipe", "pipe", "pipe"] });
            const chunks: Buffer[] = [];
            const errors: Buffer[] = [];
            let inputError: Error | undefined;
            child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
            child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
            child.on("error", reject);
            child.stdin.on("error", error => { inputError = error; });
            child.on("close", code => {
                if (code !== 0 || inputError) reject(new Error(
                    `Companion thumbnail encoding failed: ${Buffer.concat(errors).toString().trim() || inputError?.message || `exit ${code}`}`));
                else resolve(Buffer.concat(chunks));
            });
            child.stdin.end(source);
        });
        return { data: result, extension: "webp" };
    });
}

export async function companionThumbnailData(key: string, gender?: CompanionGender, pregnant = false, size: ThumbnailSize = 104):
    Promise<StoredCompanionImage | undefined> {
    const identity = companionIdentity(key);
    if (!identity || identity.variant) return undefined;
    const image = companionImage(key, gender, pregnant);
    if (!image) return undefined;
    if (image.extension === "gif" || image.extension === "webp") {
        return { data: image.data ?? await readFile(image.path), extension: image.extension };
    }
    const stat = image.data ? null : statSync(image.path);
    const signature = image.data ? image.path : `${image.path}:${stat!.size}:${stat!.mtimeMs}`;
    const cacheKey = JSON.stringify([key, pregnant ? "pregnant" : gender === "M" ? "male" : "default", size]);
    let cached = thumbnailCache.get(cacheKey);
    if (!cached || cached.signature !== signature) {
        const data = (async () => {
            const source = image.data ?? await readFile(image.path);
            if (image.extension === "png" && source.includes(Buffer.from("acTL"))) {
                return { data: source, extension: image.extension };
            }
            try {
                return { data: await readFile(join(thumbnailDirectory, companionThumbnailFilename(source, size))), extension: "webp" };
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            }
            return renderCompanionThumbnail(source, image.extension, size);
        })();
        cached = { key, signature, data };
        if (!thumbnailCache.has(cacheKey) && thumbnailCache.size >= 64) {
            const oldest = thumbnailCache.keys().next().value;
            if (oldest !== undefined) thumbnailCache.delete(oldest);
        }
        thumbnailCache.set(cacheKey, cached);
        void data.then(
            result => {
                if (result.extension !== "webp" && thumbnailCache.get(cacheKey)?.data === data) thumbnailCache.delete(cacheKey);
            },
            () => {
                if (thumbnailCache.get(cacheKey)?.data === data) thumbnailCache.delete(cacheKey);
            },
        );
    }
    return cached.data;
}

export function companionImage(key: string, gender?: CompanionGender, pregnant = false):
    { path: string; extension: string; data?: Buffer } | undefined {
    const identity = companionIdentity(key);
    if (!identity) return undefined;
    if (pregnant && gender !== "F") throw new Error("Pregnant artwork requires female gender");
    const appearance = pregnant ? "pregnant" : gender === "M" ? "male" : "default";
    const stored = storedImages.get(storedImageKey(identity.baseKey, appearance));
    if (stored) return { path: `database:${identity.baseKey}:${appearance}`, extension: stored.extension, data: stored.data };
    const names = [...new Set([getCompanion(key)!.name, companions[identity.baseKey].name, originalNames.get(identity.baseKey)!])];
    const candidates = pregnant ? names.map(name => `${name}_Pregnant`)
        : gender === "M" ? [...names.map(name => `${name}_Male`), ...names] : names;
    for (const name of candidates) {
        for (const extension of extensions) {
            const path = join(imageDirectory, `${name}.${extension}`);
            try {
                if (statSync(path).isFile()) return { path, extension };
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            }
        }
    }
    return undefined;
}

export function companionImageUrl(key: string, gender?: CompanionGender, pregnant = false): string | undefined {
    const query = pregnant ? "?gender=F&appearance=pregnant" : gender === "M" ? "?gender=M" : "";
    return companionImage(key, gender, pregnant) ? `/api/companions/image/${encodeURIComponent(key)}${query}` : undefined;
}

export function companionThumbnailUrl(key: string, gender?: CompanionGender, pregnant = false, size: ThumbnailSize = 104): string | undefined {
    if (companionIdentity(key)?.variant || !companionImage(key, gender, pregnant)) return undefined;
    const query = new URLSearchParams();
    if (pregnant) {
        query.set("gender", "F");
        query.set("appearance", "pregnant");
    } else if (gender === "M") query.set("gender", "M");
    if (size !== 104) query.set("size", String(size));
    const suffix = query.toString();
    return `/api/companions/thumbnail/${encodeURIComponent(key)}${suffix ? `?${suffix}` : ""}`;
}

function drawSparkle(ctx: SKRSContext2D, x: number, y: number, radius: number, opacity: number, color: string): void {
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

function drawVariantEffect(ctx: SKRSContext2D, variant: CompanionVariant, width: number, height: number, phase: number): void {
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

function variantFrames(source: Buffer, variant: CompanionVariant) {
    const image = new Image();
    image.src = source;
    if (!image.width || !image.height) throw new Error("Invalid companion image dimensions");
    const scale = Math.min(1, 448 / Math.max(image.width, image.height));
    const canvas = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = "source-atop";
    const gradient = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
    const stops: Record<CompanionVariant, string[]> = {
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

export function renderCompanionVariant(source: Buffer, variant: CompanionVariant): Buffer {
    const { width, height, frames } = variantFrames(source, variant);
    const encoder = new GifEncoder(width, height, { repeat: 0, quality: 10 });
    try {
        for (const rgba of frames) {
            // GIF has binary transparency; discard faint source pixels instead of making them opaque.
            for (let i = 3; i < rgba.length; i += 4) {
                rgba[i] = rgba[i] < 128 ? 0 : 255;
            }
            encoder.addFrame(rgba, width, height, { delay: 40 });
        }
        return encoder.finish();
    } finally {
        encoder.dispose();
    }
}

async function encodeVariant(source: Buffer, variant: CompanionVariant, format: Exclude<AnimationFormat, "gif">): Promise<Buffer> {
    return withEncoder(async () => {
        const { width, height, frames } = variantFrames(source, variant);
        const input = Buffer.concat(Array.from(frames, frame => Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength)));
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
            const data = await new Promise<Buffer>((resolve, reject) => {
                const child = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pixel_format", "rgba",
                    "-video_size", `${width}x${height}`, "-framerate", "25", "-i", "pipe:0", ...options, output],
                    { stdio: ["pipe", "pipe", "pipe"] });
                const chunks: Buffer[] = [];
                const errors: Buffer[] = [];
                let inputError: Error | undefined;
                child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
                child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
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
    });
}

export async function companionAnimationData(key: string, format: AnimationFormat = "avif", gender?: CompanionGender, pregnant = false):
    Promise<{ attachment: string | Buffer; extension: string } | undefined> {
    const image = companionImage(key, gender, pregnant);
    if (!image) return undefined;
    const identity = companionIdentity(key);
    if (!identity?.variant) return { attachment: image.data ?? image.path, extension: image.extension };
    const variant = identity.variant;
    if (format === "gif") return companionImageData(key, gender, pregnant);
    const stat = image.data ? null : statSync(image.path);
    const signature = image.data
        ? `${image.path}:${image.data.length}:${image.data.subarray(0, 32).toString("base64")}`
        : `${image.path}:${stat!.size}:${stat!.mtimeMs}`;
    const cacheKey = `${key}:${pregnant ? "pregnant" : gender === "M" ? "M" : "default"}:${format}`;
    let cached = animationCache.get(cacheKey);
    if (!cached || cached.signature !== signature) {
        const data = encodeVariant(image.data ?? readFileSync(image.path), variant, format);
        cached = { baseKey: identity.baseKey, signature, data };
        if (!animationCache.has(cacheKey) && animationCache.size >= 32) {
            const oldest = animationCache.keys().next().value;
            if (oldest !== undefined) animationCache.delete(oldest);
        }
        animationCache.set(cacheKey, cached);
        data.catch(() => {
            if (animationCache.get(cacheKey)?.data === data) animationCache.delete(cacheKey);
        });
    }
    return { attachment: await cached.data, extension: format };
}

export function companionImageData(key: string, gender?: CompanionGender, pregnant = false): { attachment: string | Buffer; extension: string } | undefined {
    const image = companionImage(key, gender, pregnant);
    if (!image) return undefined;
    const identity = companionIdentity(key);
    if (!identity?.variant) return { attachment: image.data ?? image.path, extension: image.extension };
    const variant = identity.variant;
    const stat = image.data ? null : statSync(image.path);
    const signature = image.data
        ? `${image.path}:${image.data.length}:${image.data.subarray(0, 32).toString("base64")}`
        : `${image.path}:${stat!.size}:${stat!.mtimeMs}`;
    const cacheKey = `${key}:${pregnant ? "pregnant" : gender === "M" ? "M" : "default"}`;
    const cached = variantCache.get(cacheKey);
    if (cached?.signature === signature) return { attachment: cached.data, extension: "gif" };
    const data = renderCompanionVariant(image.data ?? readFileSync(image.path), variant);
    if (!variantCache.has(cacheKey) && variantCache.size >= 32) {
        const oldest = variantCache.keys().next().value;
        if (oldest !== undefined) variantCache.delete(oldest);
    }
    variantCache.set(cacheKey, { baseKey: identity.baseKey, signature, data });
    return { attachment: data, extension: "gif" };
}
