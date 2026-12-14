import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createAnnouncement, publishLatestAnnouncement, writeAnnouncementDraft, writeAnnouncementPreview } from "../src/scripts/announcement.js";

const release = `# Changelog

## [Unreleased]

- Not released.

## [1.1.0] - 2026-12-03

**New update.**

### Companions

- Catch **new companions** and
  explore their variants with \`/companion list\`.

### Base

- Build a [Hatchery](README.md).

## [1.0.0] - 2026-12-02

First official release.

### Added

- Visit the [guide](https://prestigious.mot-dnd.org/wiki).
`;

test("generates a valid Top.gg payload from the latest released changelog entry", () => {
    const draft = createAnnouncement(release.replace(/\n/g, "\r\n"));
    expect(draft.version).toBe("1.1.0");
    expect(draft.announcement).toEqual({
        title: "Prestigious — V1.1.0 Official Release",
        content: expect.stringContaining("**New update.**\n\n### Companions\n\n- Catch **new companions** and explore their variants with `/companion list`."),
        category: "new_feature",
    });
    expect(draft.announcement.content).toContain("### Base\n\n- Build a Hatchery.");
    expect(draft.announcement.content).not.toContain("First official release");
    expect(draft.announcement.content).not.toContain("Not released.");
    expect(draft.included).toBe(2);
    expect(draft.total).toBe(2);
});

test("selects an older version and retains usable absolute links", () => {
    const draft = createAnnouncement(release, "1.0.0");
    expect(draft.version).toBe("1.0.0");
    expect(draft.announcement.content).toContain("[guide](https://prestigious.mot-dnd.org/wiki)");
    expect(draft.announcement.content).not.toContain("Catch new companions");
});

test("selects whole highlights across topics within the exact 2,000-character limit", () => {
    const header = "## [1.0.0] - 2026-12-02\n\n";
    const emptyBody = createAnnouncement(`${header}Intro.`).announcement.content;
    const exactIntro = "x".repeat(2000 - emptyBody.length + "Intro.".length);
    expect(createAnnouncement(`${header}${exactIntro}`).announcement.content).toHaveLength(2000);
    expect(() => createAnnouncement(`${header}${exactIntro}x`)).toThrow("introduction is too long");

    const draft = createAnnouncement(`${header}Highlights.\n\n### Companions\n\n- ${"A".repeat(700)}\n- ${"B".repeat(1300)}\n\n### Base\n\n- ${"C".repeat(700)}\n`);
    expect(draft.announcement.content.length).toBeLessThanOrEqual(2000);
    expect(draft.announcement.content).toContain(`- ${"A".repeat(700)}`);
    expect(draft.announcement.content).toContain(`- ${"C".repeat(700)}`);
    expect(draft.announcement.content).not.toContain("BBB");
    expect(draft.included).toBe(2);
    expect(draft.total).toBe(3);
    expect(() => createAnnouncement(`${header}### Added\n\n- ${"x".repeat(2000)}`)).toThrow("No complete changelog bullet fits");
});

test("rejects missing, invalid, empty, unsupported and overlong release content", () => {
    expect(() => createAnnouncement("# Changelog")).toThrow("No released version");
    expect(() => createAnnouncement(release, "2.0.0")).toThrow("was not found");
    expect(() => createAnnouncement(release, "../draft")).toThrow("Choose a release version");
    expect(() => createAnnouncement("## [1.0.0] - 2026-12-02\n")).toThrow("no announcement content");
    expect(() => createAnnouncement("## [1.0.0]\n\n### Added\n\nNot a bullet.")).toThrow("Unsupported changelog text");
    const version = `1.0.0-${"a".repeat(100)}`;
    expect(() => createAnnouncement(`## [${version}]\n\nRelease.`)).toThrow("title exceeds");
});

test("the actual official release produces a bounded reviewable announcement", () => {
    const changelog = readFileSync("CHANGELOG.md", "utf8");
    const { announcement, included, total } = createAnnouncement(changelog, "1.0.0");
    expect(announcement.title).toBe("Prestigious — V1.0.0 Official Release");
    expect(announcement.title.length).toBeGreaterThanOrEqual(3);
    expect(announcement.title.length).toBeLessThanOrEqual(100);
    expect(announcement.content.length).toBeGreaterThanOrEqual(10);
    expect(announcement.content.length).toBeLessThanOrEqual(2000);
    expect(announcement.content).toContain("First official release.");
    expect(announcement.content).toContain("### Player bases and breeding\n");
    expect(announcement.content).not.toContain("npm run");
    expect(included).toBeGreaterThan(0);
    expect(included).toBeLessThan(total);
});

test("writes an API-compatible JSON file without replacing a reviewed draft", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topgg-announcement-"));
    try {
        const output = join(directory, "nested", "draft.json");
        const draft = await writeAnnouncementDraft(release, output);
        const content = await readFile(output, "utf8");
        expect(JSON.parse(content)).toEqual(draft.announcement);
        expect(Object.keys(JSON.parse(content)).sort()).toEqual(["category", "content", "title"]);
        expect(draft.previewPath).toBe(join(directory, "nested", "draft.md"));
        const preview = await readFile(draft.previewPath, "utf8");
        expect(preview).toBe(`# ${draft.announcement.title}\n\n${draft.announcement.content}\n`);
        expect(preview).toContain("\n### Companions\n");
        await expect(writeAnnouncementDraft(release, output)).rejects.toThrow("Draft already exists");
        expect(await readFile(output, "utf8")).toBe(content);
        expect(await readFile(draft.previewPath, "utf8")).toBe(preview);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test("a reviewed Markdown file is preserved and does not leave a partially generated JSON draft", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topgg-announcement-"));
    try {
        const output = join(directory, "draft.json");
        const preview = join(directory, "draft.md");
        await writeFile(preview, "My reviewed preview.");
        await expect(writeAnnouncementDraft(release, output)).rejects.toThrow("Draft already exists");
        expect(await readFile(preview, "utf8")).toBe("My reviewed preview.");
        await expect(access(output)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test("previews an existing edited JSON draft without regenerating or overwriting it", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topgg-announcement-"));
    try {
        const input = join(directory, "draft.json");
        const announcement = { title: "My reviewed release", content: "**My edited announcement.**\n\n### Highlights\n\n- Use `/profile`.", category: "event" };
        const original = JSON.stringify(announcement);
        await writeFile(input, original);
        const path = await writeAnnouncementPreview(input);
        const text = `# ${announcement.title}\n\n${announcement.content}\n`;
        expect(await readFile(path, "utf8")).toBe(text);
        expect(await readFile(input, "utf8")).toBe(original);
        await expect(writeAnnouncementPreview(input)).rejects.toThrow("Draft already exists");
        expect(await readFile(path, "utf8")).toBe(text);
        const custom = join(directory, "another-review.md");
        expect(await writeAnnouncementPreview(input, custom)).toBe(custom);
        expect(await readFile(custom, "utf8")).toBe(text);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test("rejects invalid existing announcements and supports Top.gg's default category", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topgg-announcement-"));
    try {
        const input = join(directory, "draft.json");
        for (const payload of [
            { title: "ok", content: "A valid body." },
            { title: "A title", content: "x".repeat(2001) },
            { title: "A title", content: "A valid body.", category: "unknown" },
        ]) {
            await writeFile(input, JSON.stringify(payload));
            await expect(writeAnnouncementPreview(input)).rejects.toThrow("Invalid announcement");
        }
        await writeFile(input, JSON.stringify({ title: "A title", content: "A valid body." }));
        const path = await writeAnnouncementPreview(input);
        expect(await readFile(path, "utf8")).toBe("# A title\n\nA valid body.\n");
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test("publishes the latest released version's reviewed JSON with the project token", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topgg-publish-"));
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 201 }));
    try {
        const latest = { title: "Reviewed title", content: "Reviewed release notes.", category: "event" };
        await writeFile(join(directory, "topgg-1.0.0.json"), JSON.stringify({ title: "Older release", content: "Older release notes." }));
        await writeFile(join(directory, "topgg-1.1.0.json"), JSON.stringify(latest));
        const confirm = vi.fn().mockResolvedValue(true);
        const result = await publishLatestAnnouncement(release, directory, "test-token", confirm);
        expect(result.version).toBe("1.1.0");
        expect(result.title).toBe(latest.title);
        expect(result.published).toBe(true);
        expect(confirm).toHaveBeenCalledWith({ version: "1.1.0", path: join(directory, "topgg-1.1.0.json"), title: latest.title });
        expect(fetchMock).toHaveBeenCalledOnce();
        expect(fetchMock).toHaveBeenCalledWith("https://top.gg/api/v1/projects/@me/announcements", {
            method: "POST",
            headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
            body: JSON.stringify(latest),
            redirect: "error",
        });
    } finally {
        fetchMock.mockRestore();
        await rm(directory, { recursive: true, force: true });
    }
});

test("refuses to publish without a token or valid latest draft and surfaces API errors", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topgg-publish-"));
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response("Cooldown", { status: 429, headers: { "Retry-After": "120" } }),
    );
    const confirm = vi.fn().mockResolvedValue(true);
    try {
        await expect(publishLatestAnnouncement(release, directory, undefined, confirm)).rejects.toThrow("Set TOP_GG_TOKEN");
        await writeFile(join(directory, "topgg-1.0.0.json"), JSON.stringify({ title: "Older release", content: "Older release notes." }));
        await expect(publishLatestAnnouncement(release, directory, "test-token", confirm)).rejects.toThrow("No draft for release 1.1.0");
        await writeFile(join(directory, "topgg-1.1.0.json"), JSON.stringify({ title: "x", content: "Invalid." }));
        await expect(publishLatestAnnouncement(release, directory, "test-token", confirm)).rejects.toThrow("Invalid announcement");
        expect(fetchMock).not.toHaveBeenCalled();
        expect(confirm).not.toHaveBeenCalled();
        await writeFile(join(directory, "topgg-1.1.0.json"), JSON.stringify({ title: "Valid title", content: "Valid release notes." }));
        await expect(publishLatestAnnouncement(release, directory, "test-token", confirm)).rejects.toThrow("HTTP 429 (Retry-After: 120 seconds): Cooldown");
        expect(fetchMock).toHaveBeenCalledOnce();
    } finally {
        fetchMock.mockRestore();
        await rm(directory, { recursive: true, force: true });
    }
});

test("does not send an announcement when confirmation is declined", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topgg-publish-"));
    const fetchMock = vi.spyOn(globalThis, "fetch");
    try {
        await writeFile(join(directory, "topgg-1.1.0.json"), JSON.stringify({ title: "Valid title", content: "Valid release notes." }));
        const confirm = vi.fn().mockResolvedValue(false);
        const result = await publishLatestAnnouncement(release, directory, "test-token", confirm);
        expect(confirm).toHaveBeenCalledWith({ version: "1.1.0", path: join(directory, "topgg-1.1.0.json"), title: "Valid title" });
        expect(result.published).toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();
    } finally {
        fetchMock.mockRestore();
        await rm(directory, { recursive: true, force: true });
    }
});
