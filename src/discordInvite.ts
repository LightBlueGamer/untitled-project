export function botInviteUrl(clientId: string | undefined, guildId?: string): string | null {
    if (!clientId) return null;
    const url = `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(clientId)}&scope=bot%20applications.commands&permissions=268520448`;
    return guildId ? `${url}&guild_id=${encodeURIComponent(guildId)}&disable_guild_select=true` : url;
}
