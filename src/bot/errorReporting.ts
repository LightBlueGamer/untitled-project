import { BaseInteraction, DiscordAPIError, Message, MessageFlags, RESTJSONErrorCodes } from "discord.js";
import { describeError, recordOpsEvent } from "../core/opsEvents.js";

const FAILURE_MESSAGE = "Something went wrong. Please try again.";

function customIdLabel(customId: string): string {
    return customId.split(":").slice(0, 2).join(":").replace(/\d{3,}/g, "#").slice(0, 60);
}

export function describeBotContext(eventName: string, subject: unknown): string {
    if (subject instanceof BaseInteraction) {
        if (subject.isChatInputCommand()) {
            const parts = [subject.commandName, subject.options.getSubcommandGroup(false), subject.options.getSubcommand(false)];
            return `/${parts.filter(Boolean).join(" ")}`;
        }
        if (subject.isAutocomplete()) return `/${subject.commandName} autocomplete`;
        if (subject.isButton()) return `Button ${customIdLabel(subject.customId)}`;
        if (subject.isAnySelectMenu()) return `Menu ${customIdLabel(subject.customId)}`;
        if (subject.isModalSubmit()) return `Form ${customIdLabel(subject.customId)}`;
        if (subject.isCommand()) return `/${subject.commandName}`;
        return `Interaction in ${eventName}`;
    }
    if (subject instanceof Message) return "Message handling";
    return `Event ${eventName}`;
}

const expectedInteractionErrors = new Set<unknown>([RESTJSONErrorCodes.UnknownInteraction, RESTJSONErrorCodes.InteractionHasAlreadyBeenAcknowledged]);

export function isExpectedInteractionError(error: unknown): error is DiscordAPIError {
    return error instanceof DiscordAPIError && expectedInteractionErrors.has(error.code);
}

export function reportBotError(context: string, error: unknown): void {
    if (isExpectedInteractionError(error)) {
        console.warn(`${context} failed because the interaction expired or was already answered:`, error.message);
        return;
    }
    console.error(`${context} failed:`, error);
    void recordOpsEvent({ source: "bot", kind: "bot_error", level: "error", title: `${context} failed`, body: describeError(error) });
}

async function tellUser(subject: unknown): Promise<void> {
    if (!(subject instanceof BaseInteraction) || !subject.isRepliable() || subject.replied) return;
    if (subject.deferred) await subject.editReply({ content: FAILURE_MESSAGE });
    else await subject.reply({ content: FAILURE_MESSAGE, flags: [MessageFlags.Ephemeral] });
}

export function safeEventHandler(eventName: string, execute: (...args: unknown[]) => unknown): (...args: unknown[]) => void {
    return (...args: unknown[]) => {
        void Promise.resolve().then(() => execute(...args)).catch(async (error: unknown) => {
            reportBotError(describeBotContext(eventName, args[0]), error);
            await tellUser(args[0]).catch(() => undefined);
        });
    };
}
