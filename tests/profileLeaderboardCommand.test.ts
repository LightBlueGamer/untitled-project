import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createCanvas, GifEncoder, loadImage, type SKRSContext2D } from "@napi-rs/canvas";
import { InteractionType, MessageFlags, type BaseInteraction, type ButtonInteraction, type ChatInputCommandInteraction } from "discord.js";

vi.mock("../src/core/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
vi.mock("../src/core/opsEvents.js", () => ({ recordOpsEvent: vi.fn(async () => undefined), describeError: String }));
import Player from "../src/classes/Player.js";
import * as companionInstances from "../src/game/companions/companionInstances.js";
import * as companionImages from "../src/resources/companionImages.js";
import * as profileCardArt from "../src/game/players/profileCardArt.js";
import profile from "../src/bot/commands/profile.js";
import leaderboard, { handleLeaderboardButton, leaderboardView, rankPlayers } from "../src/bot/commands/leaderboard.js";
import { profileImage, profileXpPercent } from "../src/bot/ledgerImages.js";
import interactionEvent from "../src/bot/events/interactionCreate.js";
import buttonEvent from "../src/bot/events/buttonInteraction.js";

beforeEach(() => {
    vi.stubEnv("WEBSITE_URL", "https://game.example/");
    vi.spyOn(profileCardArt, "getApprovedProfileArt").mockResolvedValue(null);
    vi.spyOn(Player, "findAll").mockResolvedValue([]);
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

function players(count: number): Player[] {
    return Array.from({ length: count }, (_, index) =>
        new Player(`Player ${index + 1}`, String(100 + index), { balance: count - index, level: 1 }),
    );
}

describe("image profile command", () => {
    test("renders circular badges on the card and describes them in the attachment", async () => {
        const player = new Player("Hero", "123", { balance: 100, experience: 45 });
        vi.stubEnv("DEVELOPER_ID", "123");
        vi.stubEnv("ARTIST_ID", "123");
        vi.spyOn(Player, "get").mockResolvedValue(player);
        vi.mocked(Player.findAll).mockResolvedValue([player]);
        const ctx = Object.getPrototypeOf(createCanvas(1, 1).getContext("2d")) as SKRSContext2D;
        const text = vi.spyOn(ctx, "fillText");
        const drawImage = vi.spyOn(ctx, "drawImage");
        const arcs = vi.spyOn(ctx, "arc");
        const editReply = vi.fn();
        await profile.execute({
            user: { id: "123" }, client: {}, options: { getUser: () => null }, deferReply: vi.fn(), editReply,
        } as unknown as ChatInputCommandInteraction);
        expect(text.mock.calls.map(call => call[0])).not.toEqual(expect.arrayContaining(["$1", "★1"]));
        expect(drawImage.mock.calls.filter(call => call[2] === 70 && call[3] === 36 && call[4] === 36)).toHaveLength(4);
        expect(arcs.mock.calls.filter(call => call[2] === 18)).toHaveLength(8);
        expect(text.mock.calls.find(call => call[0] === "Hero")?.[3]).toBeLessThan(800);
        expect(editReply.mock.calls[0][0].files[0].description)
            .toContain("Developer. Artist. Money rank #1. XP rank #1.");
    });

    test.each([1, 2, 3])("centers each badge symbol in the rendered card for rank %i", async rank => {
        const image = await loadImage(profileImage(new Player("Hero", "123"), [], null,
            { developer: true, artist: true, moneyRank: rank, xpRank: rank }));
        const canvas = createCanvas(image.width, image.height);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        for (const centerX of [894, 938, 982, 1026]) {
            const pixels = ctx.getImageData(centerX - 15, 73, 30, 30).data;
            const points: [number, number][] = [];
            for (let y = 0; y < 30; y++) {
                for (let x = 0; x < 30; x++) {
                    if ((x + 0.5 - 15) ** 2 + (y + 0.5 - 15) ** 2 > 15 ** 2) continue;
                    if (pixels[(y * 30 + x) * 4] > 80) points.push([x + 0.5 - 15, y + 0.5 - 15]);
                }
            }
            expect(points.length).toBeGreaterThan(0);
            for (const axis of [0, 1] as const) {
                const coordinates = points.map(point => point[axis]);
                expect(Math.abs((Math.min(...coordinates) + Math.max(...coordinates)) / 2)).toBeLessThanOrEqual(1);
            }
        }
    });
    test("renders an animated profile with a shimmer confined to the actual XP progress", async () => {
        const player = new Player("Adventurer", "123", { level: 1, experience: 45, prestige: 2, skillPoints: 3, balance: 1234 });
        const frames = vi.spyOn(GifEncoder.prototype, "addFrame");
        const contextPrototype = Object.getPrototypeOf(createCanvas(1, 1).getContext("2d")) as SKRSContext2D;
        const drawText = vi.spyOn(contextPrototype, "fillText");
        const buffer = profileImage(player);
        expect(drawText.mock.calls.map(call => call[0])).toContain("Prestige 2  ·  Level 1  ·  $1,234");
        expect(drawText.mock.calls.map(call => call[0])).toContain("50.0%");
        expect(drawText.mock.calls.map(call => call[0])).toContain("No companions equipped.");
        expect(drawText.mock.calls.map(call => call[0])).not.toContain("PRESTIGIOUS LEDGER  ·  ADVENTURER PROFILE");
        expect(buffer.subarray(0, 6).toString()).toBe("GIF89a");
        expect(frames).toHaveBeenCalledTimes(24);
        const firstBar = frames.mock.calls[1][0];
        const laterBar = frames.mock.calls[10][0];
        expect(frames.mock.calls[1].slice(1)).toEqual([940, 20, { left: 80, top: 286, delay: 125 }]);
        const pixel = (frame: Uint8Array, x: number) => [...frame.slice((10 * 940 + x) * 4, (10 * 940 + x) * 4 + 4)];
        expect(pixel(firstBar, 200)).not.toEqual(pixel(laterBar, 200));
        expect(pixel(firstBar, 800)).toEqual(pixel(laterBar, 800));
        const image = await loadImage(buffer);
        expect([image.width, image.height]).toEqual([1100, 500]);
        const canvas = createCanvas(image.width, image.height);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        const filled = ctx.getImageData(300, 296, 1, 1).data;
        const empty = ctx.getImageData(800, 296, 1, 1).data;
        expect(filled[0]).toBeGreaterThan(180);
        expect(empty[0]).toBeLessThan(40);
        expect(ctx.getImageData(0, 0, 1, 1).data[3]).toBe(0);
        expect(ctx.getImageData(550, 10, 1, 1).data[3]).toBe(255);
        expect([...ctx.getImageData(550, 2, 1, 1).data]).not.toEqual([...ctx.getImageData(550, 10, 1, 1).data]);
    });

    test("keeps the same card dimensions with one equipped companion", async () => {
        const image = await loadImage(profileImage(new Player("Test", "123"), [{ key: "coinling" }]));
        expect([image.width, image.height]).toEqual([1100, 500]);
    });

    test("renders approved artwork on the Discord card", async () => {
        const artwork = createCanvas(1100, 500);
        const ctx = artwork.getContext("2d");
        ctx.fillStyle = "#ff0000";
        ctx.fillRect(0, 0, artwork.width, artwork.height);
        vi.mocked(profileCardArt.getApprovedProfileArt).mockResolvedValue(artwork.toBuffer("image/png"));
        vi.spyOn(Player, "get").mockResolvedValue(new Player("Hero", "123"));
        const editReply = vi.fn();
        await profile.execute({
            user: { id: "123" }, client: {}, options: { getUser: () => null }, deferReply: vi.fn(), editReply,
        } as unknown as ChatInputCommandInteraction);
        expect(profileCardArt.getApprovedProfileArt).toHaveBeenCalledWith("123");
        const image = await loadImage(editReply.mock.calls[0][0].files[0].attachment);
        const output = createCanvas(image.width, image.height);
        const outputCtx = output.getContext("2d");
        outputCtx.drawImage(image, 0, 0);
        const pixel = outputCtx.getImageData(500, 155, 1, 1).data;
        expect(pixel[0]).toBeGreaterThan(pixel[1] + 30);
        expect([image.width, image.height]).toEqual([1100, 500]);
    });

    test("renders the smaller profile labels larger without changing card dimensions", async () => {
        const contextPrototype = Object.getPrototypeOf(createCanvas(1, 1).getContext("2d")) as SKRSContext2D;
        const original = contextPrototype.fillText;
        const fonts = new Map<string, string>();
        vi.spyOn(contextPrototype, "fillText").mockImplementation(function (value, x, y, maxWidth) {
            fonts.set(value, this.font);
            original.call(this, value, x, y, maxWidth);
        });
        const player = new Player("Hero", "123", { experience: 45 });
        const image = await loadImage(profileImage(player, [{ key: "coinling", nickname: "Lucky" }]));
        profileImage(player);
        expect([image.width, image.height]).toEqual([1100, 500]);
        const ctx = createCanvas(1, 1).getContext("2d");
        for (const [value, oldFont] of [
            ["Prestige 0  ·  Level 1  ·  $0", "17px DejaVu Sans"],
            ["LEVEL PROGRESS", "bold 15px DejaVu Sans"],
            ["50.0%", "bold 20px DejaVu Sans"],
            ["EQUIPPED COMPANIONS", "bold 14px DejaVu Sans"],
            ["Lucky", "bold 18px DejaVu Serif"],
            ["Coinling", "14px DejaVu Sans"],
            ["No companions equipped.", "17px DejaVu Sans"],
        ]) {
            ctx.font = oldFont;
            const previous = ctx.measureText(value);
            const font = fonts.get(value);
            expect(font).toBeDefined();
            ctx.font = font!;
            const current = ctx.measureText(value);
            expect(current.actualBoundingBoxAscent + current.actualBoundingBoxDescent)
                .toBeGreaterThan(previous.actualBoundingBoxAscent + previous.actualBoundingBoxDescent);
        }
    });

    test("adapts text to the local background without dimming the artwork", async () => {
        const artwork = createCanvas(1100, 500);
        const background = artwork.getContext("2d");
        background.fillStyle = "#ffffff";
        background.fillRect(0, 0, 550, 500);
        background.fillStyle = "#111111";
        background.fillRect(550, 0, 550, 500);
        const contextPrototype = Object.getPrototypeOf(createCanvas(1, 1).getContext("2d")) as SKRSContext2D;
        const original = contextPrototype.fillText;
        const textColors = new Map<string, string>();
        vi.spyOn(contextPrototype, "fillText").mockImplementation(function (value, x, y, maxWidth) {
            textColors.set(value, String(this.fillStyle));
            original.call(this, value, x, y, maxWidth);
        });
        const frames = vi.spyOn(GifEncoder.prototype, "addFrame");
        const image = await loadImage(profileImage(new Player("Hero", "123", { experience: 45 }), [], artwork.toBuffer("image/png")));
        expect(textColors.get("Hero")).toBe("#000000");
        expect(textColors.get("50.0%")).toBe("#ffffff");
        const frame = frames.mock.calls[0][0];
        const pixel = (x: number, y: number) => [...frame.slice((y * 1100 + x) * 4, (y * 1100 + x) * 4 + 4)];
        expect(pixel(500, 155).slice(0, 3)).toEqual([255, 255, 255]);
        expect(pixel(700, 155).slice(0, 3)).toEqual([17, 17, 17]);
        expect(pixel(500, 270)[0]).toBeGreaterThan(170);
        expect(pixel(500, 270)[0]).toBeLessThan(230);
        const canvas = createCanvas(image.width, image.height);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        expect(ctx.getImageData(500, 155, 1, 1).data[0]).toBeGreaterThan(240);
    });

    test.each([
        [0, 90, "0.0"],
        [33, 90, "36.7"],
        [180, 90, "100.0"],
        [10, 0, "0.0"],
    ])("formats bounded XP progress for %i of %i", (experience, required, expected) => {
        expect(profileXpPercent(experience, required).toFixed(1)).toBe(expected);
    });

    test.each([
        [0, [16, 14, 24, 255]],
        [90, [232, 184, 92, 255]],
        [180, [232, 184, 92, 255]],
    ])("clamps the XP bar at the endpoints for %i XP", async (experience, color) => {
        const image = await loadImage(profileImage(new Player("Test", "123", { level: 1, experience })));
        const canvas = createCanvas(image.width, image.height);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        const actual = ctx.getImageData(800, 296, 1, 1).data;
        expect(actual[0]).toBeGreaterThanOrEqual(color[0] - 25);
        expect(actual[0]).toBeLessThanOrEqual(color[0] + 25);
    });

    test("defers publicly and sends the requested profile as an accessible image", async () => {
        const player = new Player("Hero", "123", { experience: 45, prestige: 2, skillPoints: 3, balance: 1234 });
        vi.spyOn(Player, "get").mockResolvedValue(player);
        const deferReply = vi.fn(), editReply = vi.fn();
        await profile.execute({
            user: { id: "123" }, client: {}, options: { getUser: () => null }, deferReply, editReply,
        } as unknown as ChatInputCommandInteraction);
        expect(deferReply).toHaveBeenCalledWith();
        expect(editReply).toHaveBeenCalledWith(expect.objectContaining({ files: [expect.objectContaining({
            name: "profile.gif", attachment: expect.any(Buffer),
            description: "Hero: prestige 2, level 1, 45 of 90 XP (50.0%), balance $1234.",
        })] }));
        expect(editReply.mock.calls[0][0].components[0].toJSON().components[0]).toMatchObject({
            label: "View profile on website", style: 5, url: "https://game.example/profile?id=123",
        });
    });

    test("shows each equipped companion, using the selected copy's name and artwork", async () => {
        const player = new Player("Hero", "123", {
            equippedCompanions: ["coinling", "mossprout", "retired"], prestigeCompanionSlot: true, skills: ["companion_bond"],
        });
        vi.spyOn(Player, "get").mockResolvedValue(player);
        const potential = { HP: 1, DMG: 1, DEF: 1, SPD: 1, CRIT: 1 };
        vi.spyOn(companionInstances, "getProfileCompanionInstances").mockResolvedValue([
            { id: "1", key: "coinling", gender: "F", nickname: "Wrong copy", potential, equipped: false, teamSlot: null },
            { id: "2", key: "coinling", gender: "M", nickname: "Lucky", potential, equipped: true, teamSlot: null },
            { id: "3", key: "mossprout", gender: "F", nickname: null, potential, equipped: true, teamSlot: null },
        ]);
        const artwork = vi.spyOn(companionImages, "companionImage");
        const editReply = vi.fn();
        await profile.execute({
            user: { id: "123" }, client: {}, options: { getUser: () => null }, deferReply: vi.fn(), editReply,
        } as unknown as ChatInputCommandInteraction);
        const file = editReply.mock.calls[0][0].files[0];
        expect(file.description).toContain("Equipped companions: Lucky (Coinling), Mossprout, retired.");
        expect(artwork).toHaveBeenCalledWith("coinling", "M");
        expect(artwork).toHaveBeenCalledWith("mossprout", "F");
        expect(artwork).toHaveBeenCalledWith("retired", undefined);
        const image = await loadImage(file.attachment);
        expect([image.width, image.height]).toEqual([1100, 500]);
        const canvas = createCanvas(image.width, image.height);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        expect(ctx.getImageData(0, 0, 1, 1).data[3]).toBe(0);
        const art = ctx.getImageData(56, 392, 90, 90).data;
        const colors = new Set(Array.from({ length: art.length / 4 }, (_, i) => `${art[i * 4]},${art[i * 4 + 1]},${art[i * 4 + 2]}`));
        expect(colors.size).toBeGreaterThan(10);
    });

    test("views another existing player without creating a record and reports missing profiles", async () => {
        const get = vi.spyOn(Player, "get");
        const find = vi.spyOn(Player, "findById").mockResolvedValueOnce(null).mockResolvedValueOnce(new Player("Other", "456"));
        const editReply = vi.fn();
        const interaction = {
            user: { id: "123" }, client: {}, options: { getUser: () => ({ id: "456" }) },
            deferReply: vi.fn(), editReply,
        } as unknown as ChatInputCommandInteraction;
        await profile.execute(interaction);
        expect(editReply).toHaveBeenLastCalledWith("That player does not have a profile yet.");
        await profile.execute(interaction);
        expect(editReply.mock.lastCall?.[0].files[0].name).toBe("profile.gif");
        expect(editReply.mock.lastCall?.[0].components[0].toJSON().components[0].url).toBe("https://game.example/profile?id=456");
        expect(find).toHaveBeenCalledWith("456");
        expect(get).not.toHaveBeenCalled();
    });
});

describe("image leaderboard command", () => {
    test("ranks by the website's prestige, level, experience, balance, and ID order", () => {
        const entries = [
            new Player("id2", "2", { prestige: 1, level: 2, experience: 5, balance: 50 }),
            new Player("id1", "1", { prestige: 1, level: 2, experience: 5, balance: 50 }),
            new Player("rich", "3", { prestige: 1, level: 2, experience: 5, balance: 51 }),
            new Player("experienced", "4", { prestige: 1, level: 2, experience: 6, balance: 0 }),
            new Player("higher level", "5", { prestige: 1, level: 3 }),
            new Player("higher prestige", "6", { prestige: 2, level: 1 }),
        ];
        expect(rankPlayers(entries).map(player => player.id)).toEqual(["6", "5", "4", "3", "1", "2"]);
        expect(entries[0].id).toBe("2");
    });

    test("renders ten players, clamps pages, and disables boundary buttons", async () => {
        const ranked = rankPlayers(players(23));
        const first = leaderboardView(ranked, "122", 0);
        expect(first.components[0].components.slice(0, 3).map(button => button.data.disabled)).toEqual([true, false, false]);
        expect(first.components[0].toJSON().components[3]).toMatchObject({
            label: "View leaderboard on website", style: 5, url: "https://game.example/leaderboard",
        });
        expect(first.files[0].description).toContain("#10 Player 10");
        expect(first.files[0].description).toContain("#1 Player 1: P0, L1, 0 XP, $23.");
        expect(first.files[0].description).not.toContain("#11 Player 11");
        const image = await loadImage(first.files[0].attachment);
        expect([image.width, image.height]).toEqual([1100, 1050]);
        const last = leaderboardView(ranked, "122", 99);
        expect(last.components[0].components.slice(0, 3).map(button => button.data.disabled)).toEqual([false, false, true]);
        expect(last.files[0].description).toContain("#23 Player 23");
        expect(last.files[0].description).not.toContain("#10 Player 10");
        const empty = leaderboardView([], "122", 0);
        expect(empty.content).toContain("not on the leaderboard");
        expect(empty.components[0].components.slice(0, 3).map(button => button.data.disabled)).toEqual([true, true, true]);
        expect(empty.components[0].toJSON().components[3].url).toBe("https://game.example/leaderboard");
    });

    test("sends a public image without creating a player", async () => {
        const get = vi.spyOn(Player, "get");
        vi.spyOn(Player, "findAll").mockResolvedValue(players(11));
        const deferReply = vi.fn(), editReply = vi.fn();
        await leaderboard.execute({ user: { id: "100" }, deferReply, editReply } as unknown as ChatInputCommandInteraction);
        expect(deferReply).toHaveBeenCalledWith();
        expect(editReply.mock.calls[0][0].files[0].name).toBe("leaderboard.png");
        expect(editReply.mock.calls[0][0].files[0].description).toContain("page 1 of 2");
        expect(get).not.toHaveBeenCalled();
    });

    test("buttons check ownership and navigate fresh rankings, replacing the image", async () => {
        const find = vi.spyOn(Player, "findAll").mockResolvedValue(players(23));
        const reply = vi.fn(), deferUpdate = vi.fn(), editReply = vi.fn();
        const button = {
            customId: "leaderboard:122:0:mine", user: { id: "999" }, reply, deferUpdate, editReply,
        } as unknown as ButtonInteraction;
        await handleLeaderboardButton(button);
        expect(reply).toHaveBeenCalledWith(expect.objectContaining({ flags: [MessageFlags.Ephemeral] }));
        expect(find).not.toHaveBeenCalled();
        Object.assign(button, { user: { id: "122" } });
        await handleLeaderboardButton(button);
        expect(deferUpdate).toHaveBeenCalledOnce();
        expect(editReply.mock.lastCall?.[0].files[0].description).toContain("page 3 of 3");
        expect(editReply.mock.lastCall?.[0].components[0].toJSON().components[3].url).toBe("https://game.example/leaderboard");
        expect(editReply.mock.lastCall?.[0].attachments).toEqual([]);
        Object.assign(button, { customId: "leaderboard:122:2:previous" });
        await handleLeaderboardButton(button);
        expect(editReply.mock.lastCall?.[0].files[0].description).toContain("page 2 of 3");
        find.mockResolvedValueOnce(players(5));
        Object.assign(button, { customId: "leaderboard:122:1:next" });
        await handleLeaderboardButton(button);
        expect(editReply.mock.lastCall?.[0].files[0].description).toContain("page 1 of 1");
        expect(editReply.mock.lastCall?.[0].content).toContain("not on the leaderboard");
        Object.assign(button, { customId: "leaderboard:122:999999999999999999999:next" });
        await handleLeaderboardButton(button);
        expect(find).toHaveBeenCalledTimes(3);
    });

    test("interaction dispatch does not create players before handling these commands or buttons", async () => {
        const get = vi.spyOn(Player, "get");
        const emit = vi.fn();
        const interaction = {
            user: { id: "123", bot: false }, client: { emit }, commandName: "leaderboard",
            isChatInputCommand: () => true, isAutocomplete: () => false,
        } as unknown as BaseInteraction;
        await interactionEvent.execute(interaction);
        expect(emit).toHaveBeenCalledWith("chatInputCommandInteraction", interaction);
        const button = {
            user: { id: "123", bot: false }, client: { emit }, customId: "leaderboard:123:0:mine", type: InteractionType.MessageComponent,
            isChatInputCommand: () => false, isAutocomplete: () => false, isContextMenuCommand: () => false,
            isStringSelectMenu: () => false, isButton: () => true,
        } as unknown as BaseInteraction;
        await interactionEvent.execute(button);
        expect(emit).toHaveBeenCalledWith("buttonInteraction", button);
        const startCommand = {
            user: { id: "123", bot: false }, client: { emit }, commandName: "start",
            isChatInputCommand: () => true, isAutocomplete: () => false,
        } as unknown as BaseInteraction;
        await interactionEvent.execute(startCommand);
        expect(emit).toHaveBeenCalledWith("chatInputCommandInteraction", startCommand);
        expect(get).not.toHaveBeenCalled();
    });

    test("reports a leaderboard load failure after deferring the button", async () => {
        vi.spyOn(Player, "findAll").mockRejectedValue(new Error("offline"));
        vi.spyOn(console, "error").mockImplementation(() => {});
        const editReply = vi.fn();
        const interaction = {
            user: { id: "123", bot: false }, customId: "leaderboard:123:0:next",
            deferred: false, replied: false, editReply,
            deferUpdate: vi.fn(async () => { interaction.deferred = true; }),
        };
        await buttonEvent.execute(interaction as unknown as ButtonInteraction);
        expect(editReply).toHaveBeenCalledWith({ content: "Could not load the leaderboard. Please try again." });
        expect(console.error).toHaveBeenCalledWith("Leaderboard button failed:", expect.any(Error));
    });
});
