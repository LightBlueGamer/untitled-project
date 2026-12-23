import { mkdir, open, readFile, unlink, type FileHandle } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { config } from "dotenv";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const contentLimit = 2000;
const footer = "[Explore the bot](https://prestigious.mot-dnd.org)\n\n[Full guide](https://prestigious.mot-dnd.org/wiki)";
const releaseHeading = /^## \[([^\]]+)\](?: - \d{4}-\d{2}-\d{2})?\s*$/;
const versionPattern = /^\d+\.\d+\.\d+(?:-[\da-zA-Z.-]+)?(?:\+[\da-zA-Z.-]+)?$/;

function markdownText(text: string): string {
    return text.replace(/\[([^\]]+)\]\(([^)]+)\)/g,
        (match, label: string, url: string) => /^https?:\/\//.test(url) ? match : label)
        .replace(/\s+/g, " ").trim();
}

function findRelease(lines: string[], requestedVersion?: string) {
    if (requestedVersion !== undefined && !versionPattern.test(requestedVersion)) {
        throw new Error("Choose a release version such as 1.0.0.");
    }
    const start = lines.findIndex(line => {
        const version = line.match(releaseHeading)?.[1];
        return version !== undefined && versionPattern.test(version) && (!requestedVersion || version === requestedVersion);
    });
    if (start < 0) throw new Error(requestedVersion ? `Release ${requestedVersion} was not found in CHANGELOG.md.` : "No released version was found in CHANGELOG.md.");
    return { start, version: lines[start].match(releaseHeading)![1] };
}

export function createAnnouncement(changelog: string, requestedVersion?: string) {
    const lines = changelog.replace(/\r\n?/g, "\n").split("\n");
    const { start, version } = findRelease(lines, requestedVersion);
    const title = `Prestigious — V${version} Official Release`;
    if (title.length > 100) throw new Error("Announcement title exceeds Top.gg's 100-character limit.");

    const introduction: string[] = [];
    const sections: { name: string; bullets: string[] }[] = [];
    let section: typeof sections[number] | undefined;
    let bullet: string[] = [];
    const finishBullet = () => {
        if (bullet.length && section) section.bullets.push(markdownText(bullet.join(" ")));
        bullet = [];
    };
    for (const line of lines.slice(start + 1)) {
        if (/^## /.test(line)) break;
        const heading = line.match(/^### (.+)$/);
        const entry = line.match(/^[-*] (.+)$/);
        if (heading) {
            finishBullet();
            section = { name: markdownText(heading[1]), bullets: [] };
            sections.push(section);
        } else if (entry) {
            finishBullet();
            if (!section) {
                section = { name: "Highlights", bullets: [] };
                sections.push(section);
            }
            bullet.push(entry[1]);
        } else if (/^\s+\S/.test(line) && bullet.length) {
            bullet.push(line.trim());
        } else if (!line.trim()) {
            finishBullet();
        } else if (!section) {
            introduction.push(line.trim());
        } else {
            throw new Error(`Unsupported changelog text in ${version}: ${line}. Use section headings and bullet lists.`);
        }
    }
    finishBullet();
    const intro = markdownText(introduction.join(" "));
    const selected = sections.map(() => [] as string[]);
    const render = () => [
        intro,
        ...sections.flatMap((entry, index) => selected[index].length ? [`### ${entry.name}\n\n${selected[index].map(text => `- ${text}`).join("\n")}`] : []),
        footer,
    ].filter(Boolean).join("\n\n");
    if (render().length > contentLimit) throw new Error("The release introduction is too long for Top.gg. Shorten it before generating a draft.");

    // Take one bullet per section each pass so a long first section cannot crowd out every other topic.
    const maxBullets = Math.max(0, ...sections.map(entry => entry.bullets.length));
    for (let index = 0; index < maxBullets; index++) {
        for (const [sectionIndex, entry] of sections.entries()) {
            const text = entry.bullets[index];
            if (!text) continue;
            selected[sectionIndex].push(text);
            if (render().length > contentLimit) selected[sectionIndex].pop();
        }
    }
    const included = selected.reduce((sum, entries) => sum + entries.length, 0);
    const total = sections.reduce((sum, entry) => sum + entry.bullets.length, 0);
    if (!intro && !total) throw new Error(`Release ${version} has no announcement content.`);
    if (total && !included) throw new Error("No complete changelog bullet fits Top.gg's 2,000-character limit. Shorten the introduction or bullets.");
    return {
        version, included, total,
        announcement: { title, content: render(), category: "new_feature" as const },
    };
}

function previewPathFor(path: string): string {
    return `${path.replace(/\.json$/i, "")}.md`;
}

function previewMarkdown(announcement: { title: string; content: string }): string {
    return `# ${announcement.title}\n\n${announcement.content}\n`;
}

async function writeDraftFiles(files: { path: string; content: string }[]) {
    const created: { path: string; handle: FileHandle }[] = [];
    try {
        try {
            for (const file of files) {
                await mkdir(dirname(file.path), { recursive: true });
                created.push({ path: file.path, handle: await open(file.path, "wx") });
            }
            for (const [index, file] of files.entries()) await created[index].handle.writeFile(file.content);
        } finally {
            await Promise.all(created.map(file => file.handle.close()));
        }
    } catch (error) {
        await Promise.all(created.map(file => unlink(file.path)));
        if (error instanceof Error && "code" in error && error.code === "EEXIST") {
            throw new Error(`Draft already exists: ${"path" in error ? error.path : "output file"}. Keep your edits or choose a different --output path.`, { cause: error });
        }
        throw error;
    }
}

export async function writeAnnouncementDraft(changelog: string, output?: string, version?: string) {
    const draft = createAnnouncement(changelog, version);
    const path = resolve(output ?? resolve(root, "announcements", `topgg-${draft.version}.json`));
    const previewPath = previewPathFor(path);
    await writeDraftFiles([
        { path, content: `${JSON.stringify(draft.announcement, null, 2)}\n` },
        { path: previewPath, content: previewMarkdown(draft.announcement) },
    ]);
    return { ...draft, path, previewPath };
}

function validateAnnouncement(announcement: unknown): asserts announcement is { title: string; content: string; category?: string } {
    if (!announcement || typeof announcement !== "object"
        || !("title" in announcement) || typeof announcement.title !== "string"
        || announcement.title.length < 3 || announcement.title.length > 100
        || !("content" in announcement) || typeof announcement.content !== "string"
        || announcement.content.length < 10 || announcement.content.length > contentLimit) {
        throw new Error("Invalid announcement JSON: title must be 3-100 characters and content must be 10-2,000 characters.");
    }
    const category = "category" in announcement ? announcement.category : "announcement";
    if (typeof category !== "string" || !["announcement", "event", "new_feature"].includes(category)) {
        throw new Error("Invalid announcement category. Use announcement, event, or new_feature.");
    }
}

export async function writeAnnouncementPreview(input: string, output?: string) {
    const path = resolve(input);
    const announcement: unknown = JSON.parse(await readFile(path, "utf8"));
    validateAnnouncement(announcement);
    const previewPath = resolve(output ?? previewPathFor(path));
    await writeDraftFiles([{ path: previewPath, content: previewMarkdown({ title: announcement.title, content: announcement.content }) }]);
    return previewPath;
}

export async function publishLatestAnnouncement(
    changelog: string,
    directory: string,
    token: string | undefined,
    confirm: (draft: { version: string; path: string; title: string }) => Promise<boolean>,
) {
    if (!token?.trim()) throw new Error("Set TOP_GG_TOKEN to your Top.gg v1 project token.");
    const { version } = findRelease(changelog.replace(/\r\n?/g, "\n").split("\n"));
    const path = resolve(directory, `topgg-${version}.json`);
    let json: string;
    try {
        json = await readFile(path, "utf8");
    } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") {
            throw new Error(`No draft for release ${version} at ${path}. Run npm run announcement and review the JSON first.`, { cause: error });
        }
        throw error;
    }
    const announcement: unknown = JSON.parse(json);
    validateAnnouncement(announcement);
    const draft = { version, path, title: announcement.title };
    if (!await confirm(draft)) return { ...draft, published: false };
    const response = await fetch("https://top.gg/api/v1/projects/@me/announcements", {
        method: "POST",
        headers: { Authorization: `Bearer ${token.trim()}`, "Content-Type": "application/json" },
        body: JSON.stringify(announcement),
        redirect: "error",
    });
    if (!response.ok) {
        const detail = await response.text();
        const retryAfter = response.headers.get("retry-after");
        throw new Error(`Top.gg returned HTTP ${response.status}${retryAfter ? ` (Retry-After: ${retryAfter} seconds)` : ""}${detail ? `: ${detail}` : ""}`);
    }
    return { ...draft, published: true };
}

function confirmPublication(draft: { version: string; path: string; title: string }): Promise<boolean> {
    const readline = createInterface({ input: process.stdin, output: process.stdout });
    return new Promise(resolve => {
        readline.once("close", () => resolve(false));
        readline.question(`Publish version ${draft.version} to Top.gg?\nTitle: ${draft.title}\nDraft: ${draft.path}\nConfirm [y/N]: `, answer => {
            resolve(["y", "yes"].includes(answer.trim().toLowerCase()));
            readline.close();
        });
    });
}

async function main() {
    const { values } = parseArgs({
        options: { version: { type: "string" }, output: { type: "string" }, preview: { type: "string" }, publish: { type: "boolean" }, help: { type: "boolean" } },
    });
    if (values.help) {
        console.log("Usage: npm run announcement -- [--version 1.0.0] [--output path.json]");
        console.log("Creates local Top.gg JSON and matching .md review drafts, preserving Markdown formatting from CHANGELOG.md.");
        console.log("Existing JSON: npm run announcement -- --preview path.json [--output review.md]");
        console.log("Editing the Markdown preview does not change the JSON payload.");
        console.log("Uses whole-bullet highlights within Top.gg's 2,000-character body limit.");
        console.log("Never overwrites an existing file or publishes anything.");
        console.log("Publish the latest release's reviewed JSON: npm run announcement:publish");
        return;
    }
    if (values.publish) {
        if (values.version !== undefined || values.output !== undefined || values.preview !== undefined) {
            throw new Error("--publish uses only the latest release's default draft; it cannot be combined with other options.");
        }
        const result = config({ path: resolve(root, ".env"), quiet: true });
        if (result.error && (!("code" in result.error) || result.error.code !== "ENOENT")) throw result.error;
        const published = await publishLatestAnnouncement(
            await readFile(resolve(root, "CHANGELOG.md"), "utf8"),
            resolve(root, "announcements"),
            process.env.TOP_GG_TOKEN,
            confirmPublication,
        );
        if (published.published) console.log(`Published ${published.title} from ${published.path} to Top.gg.`);
        else console.log(`Publication of version ${published.version} cancelled; nothing was sent.`);
        return;
    }
    if (values.preview !== undefined) {
        if (values.version !== undefined) throw new Error("--preview reads an existing JSON draft and cannot be combined with --version.");
        const path = await writeAnnouncementPreview(values.preview, values.output);
        console.log(`Readable preview created: ${path}`);
        console.log("The JSON was not changed and nothing was published. Edit the JSON, not the preview, to change the announcement.");
        return;
    }
    const draft = await writeAnnouncementDraft(await readFile(resolve(root, "CHANGELOG.md"), "utf8"), values.output, values.version);
    console.log(`Draft created: ${draft.path}`);
    console.log(`Readable preview: ${draft.previewPath}`);
    console.log(`Title: ${draft.announcement.title.length}/100 characters; body: ${draft.announcement.content.length}/2000 characters.`);
    console.log(`Included ${draft.included}/${draft.total} changelog bullets. Review the selected highlights before publishing.`);
    console.log(`\n${draft.announcement.title}\n\n${draft.announcement.content}\n`);
    console.log("Nothing was published. Review/edit the JSON, then copy its title, content, and category into Top.gg.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch(error => {
        console.error("Announcement command failed:", error instanceof Error ? error.message : error);
        process.exitCode = 1;
    });
}
