import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { companionThumbnailFilename, companionThumbnailSizes, renderCompanionThumbnail } from "../dist/resources/companionImages.js";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const sourceDirectory = join(root, "src/resources/companion-images");
const outputDirectory = join(root, "dist/companion-thumbnails");
await mkdir(outputDirectory, { recursive: true });
for (const name of await readdir(sourceDirectory)) {
    const extension = extname(name).slice(1).toLowerCase();
    if (!["png", "jpg", "jpeg"].includes(extension)) continue;
    const source = await readFile(join(sourceDirectory, name));
    for (const size of companionThumbnailSizes) {
        const thumbnail = await renderCompanionThumbnail(source, extension, size);
        if (thumbnail.extension !== "webp") break;
        await writeFile(join(outputDirectory, companionThumbnailFilename(source, size)), thumbnail.data);
    }
}
