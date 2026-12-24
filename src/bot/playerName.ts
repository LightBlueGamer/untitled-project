import { escapeMarkdown } from "discord.js";
import { anonymousNames } from "../web/anonymousPlayers.js";

function boldName(name: string): string {
    return `**${escapeMarkdown(name).replaceAll("@", "@\u200b")}**`;
}

export function playerMention(name: string, mention: string, anonymous = false): string {
    return anonymous ? boldName(name) : `${boldName(name)} (${mention})`;
}

export async function publicMentions(ids: readonly string[]): Promise<(id: string) => string> {
    return mentionsHiding(await anonymousNames(ids));
}

export function mentionsHiding(names: ReadonlyMap<string, string>): (id: string) => string {
    return id => {
        const name = names.get(id);
        return name === undefined ? `<@${id}>` : boldName(name);
    };
}
