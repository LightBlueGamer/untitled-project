import { afterEach, describe, expect, test, vi } from "vitest";
import { MessageFlags, type ButtonInteraction, type ChatInputCommandInteraction } from "discord.js";
import command, { createStartFlowComponents, createStartFlowEmbed, handleStartFlowButton } from "../src/bot/commands/start.js";

afterEach(() => {
    vi.restoreAllMocks();
});

describe("start command", () => {
    test("opens the first guide step privately", async () => {
        const reply = vi.fn();
        await command.execute({
            user: { id: "player-1" },
            reply,
        } as unknown as ChatInputCommandInteraction);

        expect(reply).toHaveBeenCalledWith(expect.objectContaining({
            embeds: [expect.objectContaining({ data: expect.objectContaining({ title: "Welcome: check your progress" }) })],
            flags: [MessageFlags.Ephemeral],
        }));
    });

    test("navigates and restarts the guide for its owner", async () => {
        const update = vi.fn();
        await handleStartFlowButton({
            customId: "start:flow:player-1:2",
            user: { id: "player-1" },
            update,
        } as unknown as ButtonInteraction);
        expect(update.mock.calls[0][0].embeds[0].data.title).toBe("Collect companions");

        await handleStartFlowButton({
            customId: "start:flow:player-1:0",
            user: { id: "player-1" },
            update,
        } as unknown as ButtonInteraction);
        expect(update.mock.calls[1][0].embeds[0].data.title).toBe("Welcome: check your progress");

        await handleStartFlowButton({
            customId: "start:flow:player-1:restart",
            user: { id: "player-1" },
            update,
        } as unknown as ButtonInteraction);
        expect(update.mock.calls[2][0].embeds[0].data.title).toBe("Welcome: check your progress");
    });

    test("uses unique button custom ids for every guide step", () => {
        for (const stepIndex of [0, 1, 2]) {
            const customIds = createStartFlowComponents("player-1", stepIndex)[0]
                .toJSON()
                .components
                .map((button: { custom_id: string }) => button.custom_id);
            expect(new Set(customIds).size).toBe(customIds.length);
        }
    });

    test("does not allow another player to navigate the guide", async () => {
        const reply = vi.fn();
        const update = vi.fn();
        await handleStartFlowButton({
            customId: "start:flow:owner:1",
            user: { id: "other-player" },
            reply,
            update,
        } as unknown as ButtonInteraction);
        expect(reply).toHaveBeenCalledWith(expect.objectContaining({ flags: [MessageFlags.Ephemeral] }));
        expect(update).not.toHaveBeenCalled();
    });

    test("rejects stale step indexes", async () => {
        const reply = vi.fn();
        await handleStartFlowButton({
            customId: "start:flow:player-1:99",
            user: { id: "player-1" },
            reply,
        } as unknown as ButtonInteraction);
        expect(reply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining("Run `/start`") }));
    });

    test("rejects invalid guide steps", () => {
        expect(() => createStartFlowEmbed(99)).toThrow("Unknown first-session guide step: 99");
    });
});
