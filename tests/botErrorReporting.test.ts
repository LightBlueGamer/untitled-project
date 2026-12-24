import { beforeEach, describe, expect, test, vi } from "vitest";
import {
    ApplicationCommandType, ButtonInteraction, ChatInputCommandInteraction, ComponentType, DiscordAPIError, InteractionType, Message, MessageFlags,
} from "discord.js";

const mocks = vi.hoisted(() => ({ record: vi.fn(async () => undefined) }));
vi.mock("../src/core/opsEvents.js", () => ({
    recordOpsEvent: mocks.record,
    describeError: (error: unknown) => error instanceof Error ? error.message : String(error),
}));

import { describeBotContext, reportBotError, safeEventHandler } from "../src/bot/errorReporting.js";

function command(name: string, sub: string | null, state: { deferred?: boolean; replied?: boolean } = {}) {
    return Object.assign(Object.create(ChatInputCommandInteraction.prototype), {
        type: InteractionType.ApplicationCommand,
        commandType: ApplicationCommandType.ChatInput,
        commandName: name,
        options: { getSubcommandGroup: () => null, getSubcommand: () => sub },
        deferred: state.deferred ?? false,
        replied: state.replied ?? false,
        reply: vi.fn(async () => undefined),
        editReply: vi.fn(async () => undefined),
    });
}

function button(customId: string) {
    return Object.assign(Object.create(ButtonInteraction.prototype), {
        type: InteractionType.MessageComponent,
        componentType: ComponentType.Button,
        customId,
        deferred: false,
        replied: false,
        reply: vi.fn(async () => { throw new Error("Unknown interaction"); }),
    });
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe("bot error reporting", () => {
    beforeEach(() => {
        mocks.record.mockClear();
        vi.spyOn(console, "error").mockImplementation(() => undefined);
    });

    test("names the command, button or message that failed", () => {
        expect(describeBotContext("x", command("companion", "list"))).toBe("/companion list");
        expect(describeBotContext("x", command("balance", null))).toBe("/balance");
        expect(describeBotContext("x", button("trade:accept:123456789012345678"))).toBe("Button trade:accept");
        expect(describeBotContext("x", button("prestige_buff_luck"))).toBe("Button prestige_buff_luck");
        expect(describeBotContext("x", Object.create(Message.prototype))).toBe("Message handling");
        expect(describeBotContext("guildCreate", {})).toBe("Event guildCreate");
    });

    test("catches a failing handler, records it and tells the user", async () => {
        const interaction = command("profile", null);
        safeEventHandler("chatInputCommandInteraction", async () => { throw new Error("boom"); })(interaction);
        await settle();
        expect(mocks.record).toHaveBeenCalledWith({ source: "bot", kind: "bot_error", level: "error", title: "/profile failed", body: "boom" });
        expect(interaction.reply).toHaveBeenCalledWith({ content: "Something went wrong. Please try again.", flags: [MessageFlags.Ephemeral] });
    });

    test("edits a deferred reply and leaves a finished reply alone", async () => {
        const deferred = command("shop", null, { deferred: true });
        const replied = command("shop", null, { replied: true });
        const failing = safeEventHandler("chatInputCommandInteraction", () => { throw new Error("sync boom"); });
        failing(deferred);
        failing(replied);
        await settle();
        expect(deferred.editReply).toHaveBeenCalledWith({ content: "Something went wrong. Please try again." });
        expect(replied.reply).not.toHaveBeenCalled();
        expect(replied.editReply).not.toHaveBeenCalled();
    });

    test("does not reject when telling the user fails too", async () => {
        const interaction = button("leaderboard:page:2");
        const unhandled = vi.fn();
        process.on("unhandledRejection", unhandled);
        try {
            safeEventHandler("buttonInteraction", async () => { throw new Error("db down"); })(interaction);
            await settle();
            await settle();
        } finally {
            process.off("unhandledRejection", unhandled);
        }
        expect(interaction.reply).toHaveBeenCalled();
        expect(unhandled).not.toHaveBeenCalled();
        expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({ title: "Button leaderboard:page failed" }));
    });

    test("passes every argument through when nothing fails", async () => {
        const execute = vi.fn();
        safeEventHandler("guildCreate", execute)("a", "b");
        await settle();
        expect(execute).toHaveBeenCalledWith("a", "b");
        expect(mocks.record).not.toHaveBeenCalled();
    });

    test("only logs expired or already answered interactions", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        for (const code of [10062, 40060]) {
            reportBotError("Autocomplete", new DiscordAPIError({ message: "Unknown interaction", code }, code, 404, "POST", "/interactions", {}));
        }
        expect(warn).toHaveBeenCalledTimes(2);
        expect(mocks.record).not.toHaveBeenCalled();
        reportBotError("Autocomplete", new DiscordAPIError({ message: "Missing Access", code: 50001 }, 50001, 403, "POST", "/interactions", {}));
        expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({ title: "Autocomplete failed" }));
    });
});
