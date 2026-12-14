import type {
    ChatInputCommandInteraction,
    RESTPostAPIChatInputApplicationCommandsJSONBody,
} from "discord.js";

export class Command {
    devMode: boolean;
    data: CommandData;
    execute: CommandExecutor;

    constructor(
        devMode: boolean,
        data: CommandData,
        execute: CommandExecutor
    ) {
        this.devMode = devMode;
        this.data = data;
        this.execute = execute;
    }
}

export type CommandData = RESTPostAPIChatInputApplicationCommandsJSONBody;
export type CommandName = CommandData["name"];
type CommandExecutor = (interaction: ChatInputCommandInteraction) => Promise<unknown>;