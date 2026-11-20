import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { InteractionType, MessageFlags, type BaseInteraction, type ButtonInteraction, type ChatInputCommandInteraction } from "discord.js";

vi.mock("../src/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
import Player from "../src/classes/Player.js";
import profile from "../src/bot/commands/profile.js";
import leaderboard, { handleLeaderboardButton, leaderboardView, rankPlayers } from "../src/bot/commands/leaderboard.js";
import { profileImage } from "../src/bot/ledgerImages.js";
import interactionEvent from "../src/bot/events/interactionCreate.js";
import buttonEvent from "../src/bot/events/buttonInteraction.js";

beforeEach(() => vi.stubEnv("WEBSITE_URL", "https://game.example/"));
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
    test("renders the real XP progress bar in a PNG", async () => {
        const player = new Player("Adventurer", "123", { level: 1, experience: 45, prestige: 2, skillPoints: 3, balance: 1234 });
        const buffer = profileImage(player);
        expect(buffer.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        const image = await loadImage(buffer);
        expect([image.width, image.height]).toEqual([1100, 570]);
        const canvas = createCanvas(image.width, image.height);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        expect([...ctx.getImageData(300, 296, 1, 1).data]).toEqual([232, 184, 92, 255]);
        expect([...ctx.getImageData(800, 296, 1, 1).data]).toEqual([16, 14, 24, 255]);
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
        expect([...ctx.getImageData(800, 296, 1, 1).data]).toEqual(color);
    });

    test("defers privately and sends the requested profile as an accessible image", async () => {
        const player = new Player("Hero", "123", { experience: 45, prestige: 2, skillPoints: 3, balance: 1234 });
        vi.spyOn(Player, "get").mockResolvedValue(player);
        const deferReply = vi.fn(), editReply = vi.fn();
        await profile.execute({
            user: { id: "123" }, client: {}, options: { getUser: () => null }, deferReply, editReply,
        } as unknown as ChatInputCommandInteraction);
        expect(deferReply).toHaveBeenCalledWith({ flags: [MessageFlags.Ephemeral] });
        expect(editReply).toHaveBeenCalledWith(expect.objectContaining({ files: [expect.objectContaining({
            name: "profile.png", attachment: expect.any(Buffer),
            description: "Hero: prestige 2, level 1, 45 of 90 XP, 3 skill points, balance $1234.",
        })] }));
        expect(editReply.mock.calls[0][0].components[0].toJSON().components[0]).toMatchObject({
            label: "View profile on website", style: 5, url: "https://game.example/leaderboard?id=123",
        });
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
        expect(editReply.mock.lastCall?.[0].files[0].name).toBe("profile.png");
        expect(editReply.mock.lastCall?.[0].components[0].toJSON().components[0].url).toBe("https://game.example/leaderboard?id=456");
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

    test("sends a private image without creating a player", async () => {
        const get = vi.spyOn(Player, "get");
        vi.spyOn(Player, "findAll").mockResolvedValue(players(11));
        const deferReply = vi.fn(), editReply = vi.fn();
        await leaderboard.execute({ user: { id: "100" }, deferReply, editReply } as unknown as ChatInputCommandInteraction);
        expect(deferReply).toHaveBeenCalledWith({ flags: [MessageFlags.Ephemeral] });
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
            isChatInputCommand: () => false, isAutocomplete: () => false, isContextMenuCommand: () => false, isButton: () => true,
        } as unknown as BaseInteraction;
        await interactionEvent.execute(button);
        expect(emit).toHaveBeenCalledWith("buttonInteraction", button);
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
        expect(console.error).toHaveBeenCalledWith("Failed to load leaderboard:", expect.any(Error));
    });
});
