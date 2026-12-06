import { afterEach, describe, expect, test, vi } from "vitest";
import { type AutocompleteInteraction, type BaseInteraction, type ChatInputCommandInteraction } from "discord.js";

vi.mock("../src/core/database.js", () => ({ getPool: () => ({ query: vi.fn(async () => ({ rows: [] })) }), getCache: vi.fn() }));
vi.mock("../src/resources/companionImages.js", () => ({
    companionAnimationData: (key: string) => key.startsWith("sootsqueak")
        ? { attachment: Buffer.from("variant image"), extension: "avif" } : undefined,
}));

import Player from "../src/classes/Player.js";
import command from "../src/bot/commands/compendium.js";
import autocomplete from "../src/bot/events/autoCompleteInteraction.js";
import interactionEvent from "../src/bot/events/interactionCreate.js";

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

function commandInteraction(query: string) {
    const deferReply = vi.fn(), editReply = vi.fn();
    const interaction = { options: { getString: () => query }, deferReply, editReply } as unknown as ChatInputCommandInteraction;
    return { interaction, deferReply, editReply };
}

describe("compendium command", () => {
    test("autocomplete finds items and companion variants, case-insensitively and within Discord limits", async () => {
        const respond = vi.fn();
        const interaction = {
            commandName: "compendium", options: { getFocused: () => "SOOTSQUEAK" }, respond,
        } as unknown as AutocompleteInteraction;
        await autocomplete.execute(interaction);
        expect(respond.mock.lastCall?.[0]).toContainEqual({ name: "Sootsqueak · Companion", value: "companion:sootsqueak" });
        expect(respond.mock.lastCall?.[0]).toContainEqual({ name: "Gold Sootsqueak · Companion", value: "companion:sootsqueak~gold" });
        interaction.options.getFocused = () => "iron_ore";
        await autocomplete.execute(interaction);
        expect(respond.mock.lastCall?.[0]).toContainEqual({ name: "Iron Ore · Item", value: "item:iron_ore" });
        interaction.options.getFocused = () => "";
        await autocomplete.execute(interaction);
        expect(respond.mock.lastCall?.[0]).toHaveLength(25);
        expect(respond.mock.lastCall?.[0].every((choice: { value: string }) => !choice.value.includes("~"))).toBe(true);
    });

    test("shows a selected variant with stats, a website link and its artwork", async () => {
        vi.stubEnv("WEBSITE_URL", "https://game.example/");
        const { interaction, deferReply, editReply } = commandInteraction("companion:sootsqueak~silver");
        await command.execute(interaction);
        expect(deferReply).toHaveBeenCalledWith();
        const result = editReply.mock.lastCall?.[0];
        expect(result.embeds[0].data).toMatchObject({
            title: "Silver Sootsqueak",
            url: "https://game.example/companion?key=sootsqueak~silver",
            thumbnail: { url: "attachment://companion-0.avif" },
        });
        expect(result.embeds[0].data.fields.map((field: { name: string }) => field.name)).toEqual(["Rarity", "Stats"]);
        expect(result.files[0].name).toBe("companion-0.avif");
    });

    test("looks up an item by typed name with recipe and a guide link", async () => {
        vi.stubEnv("WEBSITE_URL", "https://game.example/");
        const { interaction, editReply } = commandInteraction("healing balm");
        await command.execute(interaction);
        const embed = editReply.mock.lastCall?.[0].embeds[0].data;
        expect(embed.title).toBe("Healing Balm");
        expect(embed.url).toBe("https://game.example/item?key=healing_balm");
        expect(embed.fields.find((field: { name: string }) => field.name === "Recipe")?.value).toContain("×");
    });

    test("looks up a companion without artwork", async () => {
        const { interaction, editReply } = commandInteraction("Mossprout");
        await command.execute(interaction);
        const result = editReply.mock.lastCall?.[0];
        expect(result.embeds[0].data.title).toBe("Mossprout");
        expect(result.embeds[0].data.thumbnail).toBeUndefined();
        expect(result.files).toEqual([]);
    });

    test("reports ambiguous and unmatched searches rather than choosing an arbitrary entry", async () => {
        const ambiguous = commandInteraction("sootsqueak~");
        await command.execute(ambiguous.interaction);
        expect(ambiguous.editReply.mock.lastCall?.[0]).toContain("Multiple matches");
        expect(ambiguous.editReply.mock.lastCall?.[0]).toContain("Silver Sootsqueak");
        for (const query of ["", "does-not-exist"]) {
            const missing = commandInteraction(query);
            await command.execute(missing.interaction);
            expect(missing.editReply.mock.lastCall?.[0]).toContain("No companions or items found");
        }
    });

    test.each(["command", "autocomplete"])("dispatches %s without creating a player", async kind => {
        const get = vi.spyOn(Player, "get");
        const emit = vi.fn();
        await interactionEvent.execute({
            user: { id: "123", bot: false }, client: { emit }, commandName: "compendium",
            isChatInputCommand: () => kind === "command", isAutocomplete: () => kind === "autocomplete",
        } as unknown as BaseInteraction);
        expect(get).not.toHaveBeenCalled();
        expect(emit).toHaveBeenCalledWith(kind === "command" ? "chatInputCommandInteraction" : "autoCompleteInteraction", expect.anything());
    });
});
