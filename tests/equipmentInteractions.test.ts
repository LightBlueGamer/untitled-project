import { afterEach, describe, expect, test, vi } from "vitest";
import type { ButtonInteraction } from "discord.js";

vi.mock("../src/core/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));
vi.mock("../src/game/companions/companionStorage.js", () => ({ equipCompanion: vi.fn() }));
vi.mock("../src/game/items/itemStorage.js", () => ({ equipPlayerTool: vi.fn(), getPlayerScavengeState: vi.fn() }));

import Player from "../src/classes/Player.js";
import { equipCompanion } from "../src/game/companions/companionStorage.js";
import { equipPlayerTool, getPlayerScavengeState } from "../src/game/items/itemStorage.js";
import { handleEquipmentReplacement, replacementPrompt } from "../src/bot/equipmentInteractions.js";

afterEach(() => vi.restoreAllMocks());

describe("Discord equipment confirmation", () => {
    test("presents a choice for each equipped slot and cancel for both types", async () => {
        vi.spyOn(Player, "findById").mockResolvedValue(new Player("Player", "123", {
            prestigeCompanionSlot: true, skills: ["tool_mastery"], equippedCompanions: ["mossprout", "coinling"],
        }));
        vi.mocked(getPlayerScavengeState).mockResolvedValue({ equippedTools: ["iron_pick", "field_satchel"], nextScavengeAt: null, backpackKey: "small_pouch" });
        for (const [kind, key, labels] of [
            ["companion", "sparkit", ["Replace Mossprout", "Replace Coinling", "Cancel"]],
            ["tool", "moonlit_sieve", ["Replace Iron Pick", "Replace Field Satchel", "Cancel"]],
        ] as const) {
            const prompt = await replacementPrompt(kind, "123", key);
            const buttons = prompt.components[0].toJSON().components;
            expect(buttons.map(button => button.label)).toEqual(labels);
        }
    });

    test("rejects another user and cancellation does not mutate equipment", async () => {
        const button = {
            customId: "equip_replace:c:123:sparkit:coinling", user: { id: "999" },
            reply: vi.fn(), deferUpdate: vi.fn(), editReply: vi.fn(),
        } as unknown as ButtonInteraction;
        await handleEquipmentReplacement(button);
        expect(button.reply).toHaveBeenCalledOnce();
        expect(equipCompanion).not.toHaveBeenCalled();
        Object.assign(button, { customId: "equip_replace:c:123:sparkit:-", user: { id: "123" } });
        await handleEquipmentReplacement(button);
        expect(button.editReply).toHaveBeenCalledWith({ content: "Equipment change cancelled.", components: [] });
        expect(equipCompanion).not.toHaveBeenCalled();
    });

    test.each([
        ["c", "sparkit", "coinling", equipCompanion],
        ["t", "moonlit_sieve", "iron_pick", equipPlayerTool],
    ])("confirms %s replacement and reports stale choices", async (kind, key, old, equip) => {
        vi.mocked(equip).mockResolvedValueOnce("equipped").mockResolvedValueOnce("stale");
        const button = {
            customId: `equip_replace:${kind}:123:${key}:${old}`, user: { id: "123" },
            reply: vi.fn(), deferUpdate: vi.fn(), editReply: vi.fn(),
        } as unknown as ButtonInteraction;
        await handleEquipmentReplacement(button);
        expect(equip).toHaveBeenCalledWith("123", key, old);
        expect(button.editReply).toHaveBeenLastCalledWith(expect.objectContaining({ content: expect.stringContaining("replacing") }));
        await handleEquipmentReplacement(button);
        expect(button.editReply).toHaveBeenLastCalledWith(expect.objectContaining({ content: expect.stringContaining("changed") }));
    });

    test("variant identities work in Discord replacement buttons", async () => {
        vi.spyOn(Player, "findById").mockResolvedValue(new Player("Player", "123", { equippedCompanions: ["mossprout~silver"] }));
        const prompt = await replacementPrompt("companion", "123", "coinling~gold");
        const buttonData = prompt.components[0].toJSON().components[0];
        expect(buttonData.label).toBe("Replace Silver Mossprout");
        vi.mocked(equipCompanion).mockResolvedValueOnce("equipped");
        const interaction = { customId: buttonData.custom_id, user: { id: "123" }, deferUpdate: vi.fn(), editReply: vi.fn() } as unknown as ButtonInteraction;
        await handleEquipmentReplacement(interaction);
        expect(equipCompanion).toHaveBeenCalledWith("123", "coinling~gold", "mossprout~silver");
    });
});
