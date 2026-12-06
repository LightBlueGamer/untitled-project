import { createCanvas, Image, type Canvas } from "@napi-rs/canvas";
import { imageSize } from "image-size";
import { readExif, EXIF_TAG } from "image-size/types/exif";
import { View } from "image-size/types/view";
import { getPool } from "../../core/database.js";

export const profileArtMaxBytes = 10 * 1024 * 1024;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function validateWebp(input: Buffer, width: number, height: number): number | undefined {
    if (input.length < 20 || input.readUInt32LE(4) + 8 !== input.length) {
        throw new Error("Invalid WebP image.");
    }
    let foundImage = false;
    let foundExtended = false;
    let foundExif = false;
    let orientation: number | undefined;
    for (let offset = 12; offset < input.length;) {
        if (offset + 8 > input.length) throw new Error("Invalid WebP image.");
        const type = input.toString("ascii", offset, offset + 4);
        const size = input.readUInt32LE(offset + 4);
        const end = offset + 8 + size;
        const next = end + (size % 2);
        if (next > input.length) throw new Error("Invalid WebP image.");
        if (type === "VP8X") {
            if (foundExtended || offset !== 12 || size !== 10 || (input[offset + 8] & 0x02) !== 0) {
                throw new Error("Animated or invalid WebP images are not supported.");
            }
            foundExtended = true;
        }
        if (type === "ANIM" || type === "ANMF") throw new Error("Animated WebP images are not supported.");
        if (type === "EXIF") {
            if (foundExif) throw new Error("Invalid WebP metadata.");
            foundExif = true;
            let exif = input.subarray(offset + 8, end);
            if (exif.subarray(0, 6).equals(Buffer.from("Exif\0\0"))) exif = exif.subarray(6);
            const metadata = readExif(View.from(exif));
            if (!metadata) throw new Error("Invalid WebP metadata.");
            orientation = metadata.tags[EXIF_TAG.ORIENTATION];
        }
        if (type === "VP8 " || type === "VP8L") {
            if (foundImage) throw new Error("Invalid WebP image.");
            const frame = Buffer.concat([input.subarray(0, 12), input.subarray(offset, next)]);
            const dimensions = imageSize(frame);
            if (dimensions.width !== width || dimensions.height !== height) throw new Error("Invalid WebP dimensions.");
            foundImage = true;
        }
        offset = next;
    }
    if (!foundImage) throw new Error("Invalid WebP image.");
    return orientation;
}

export function normalizeProfileArt(input: Buffer): Buffer {
    if (input.length > profileArtMaxBytes) {
        throw new Error("Choose an image no larger than 10 MB.");
    }
    let dimensions: ReturnType<typeof imageSize>;
    try {
        dimensions = imageSize(input);
    } catch (error) {
        throw new Error("Choose a valid PNG, JPEG, or WebP image.", { cause: error });
    }
    const { width, height, type } = dimensions;
    let { orientation } = dimensions;
    if (!type || !["png", "jpg", "webp"].includes(type)) {
        throw new Error("Choose a PNG, JPEG, or WebP image.");
    }
    if (type === "png" && (input.length < 33 || !input.subarray(0, 8).equals(pngSignature) ||
        input.readUInt32BE(8) !== 13 || input.toString("ascii", 12, 16) !== "IHDR")) {
        throw new Error("Invalid PNG image.");
    }
    if (!width || !height || width > 4096 || height > 4096 || width * height > 8_000_000) {
        throw new Error("Image dimensions must be at most 4096 pixels per side and 8 megapixels.");
    }
    if (type === "webp") {
        try {
            orientation = validateWebp(input, width, height);
        } catch (error) {
            throw new Error("Invalid or animated WebP image.", { cause: error });
        }
    }
    const image = new Image();
    try {
        image.src = input;
        if (image.width !== width || image.height !== height) throw new Error("Invalid image dimensions");
        let source: Image | Canvas = image;
        if (orientation && orientation >= 5 && orientation <= 8) {
            // The decoder applies EXIF orientation when drawing but reports the unrotated dimensions.
            const rotated = createCanvas(height, width);
            const context = rotated.getContext("2d");
            context.drawImage(image, 0, 0);
            source = rotated;
        }
        const canvas = createCanvas(1100, 500);
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#1b1725";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        const scale = Math.max(canvas.width / source.width, canvas.height / source.height);
        ctx.drawImage(source, (canvas.width - source.width * scale) / 2, (canvas.height - source.height * scale) / 2, source.width * scale, source.height * scale);
        return canvas.toBuffer("image/png");
    } catch (error) {
        throw new Error("Could not decode that image.", { cause: error });
    }
}

export async function getApprovedProfileArt(userId: string): Promise<Buffer | null> {
    const result = await getPool().query<{ approved_image: Buffer | null }>(
        "SELECT approved_image FROM profile_card_art WHERE user_id = $1", [userId],
    );
    return result.rows[0]?.approved_image ?? null;
}

export function profileArtModerators(): string[] {
    return (process.env.PROFILE_ART_MODERATOR_IDS ?? "").split(",").map(id => id.trim()).filter(id => /^\d{1,20}$/.test(id));
}
