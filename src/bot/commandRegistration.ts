import { ApplicationIntegrationType, InteractionContextType } from "discord.js";
import type { CommandData } from "../classes/Command.js";

export function isGuildOnlyCommand(data: CommandData): boolean {
    return data.name === "debug";
}

export function publicCommandData(data: CommandData): CommandData {
    return {
        ...data,
        integration_types: [ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall],
        contexts: [InteractionContextType.Guild, InteractionContextType.BotDM, InteractionContextType.PrivateChannel],
    };
}
