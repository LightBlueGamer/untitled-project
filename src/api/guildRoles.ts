const manageRoles = 1n << 28n;
const administrator = 1n << 3n;
const snowflake = /^\d{1,20}$/;

interface DiscordRole {
    id: string;
    name: string;
    position: number;
    permissions: string;
    managed: boolean;
}

async function discordGet(path: string): Promise<unknown> {
    const token = process.env.DISCORD_TOKEN;
    if (!token) throw new Error("DISCORD_TOKEN is not configured");
    const response = await fetch(`https://discord.com/api/v10${path}`, {
        headers: { Authorization: `Bot ${token}` },
        signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Discord request failed (${response.status})`);
    return response.json();
}

function memberRoles(value: unknown): string[] {
    if (!value || typeof value !== "object" || !("roles" in value) || !Array.isArray(value.roles) ||
        value.roles.some(role => typeof role !== "string" || !snowflake.test(role))) {
        throw new Error("Discord returned invalid member roles");
    }
    return value.roles;
}

function compareRoles(a: DiscordRole, b: DiscordRole): number {
    if (a.position !== b.position) return a.position - b.position;
    if (a.id === b.id) return 0;
    return BigInt(a.id) < BigInt(b.id) ? 1 : -1;
}

export async function guildRoleAccess(guildId: string, userId: string, permissions: string, owner: boolean) {
    const canManage = owner || (BigInt(permissions) & (administrator | manageRoles)) !== 0n;
    if (!canManage) return { canManage: false, botCanManage: false, roles: [], canManageMember: async () => false };
    const [rolesData, botData, guildData, actorData] = await Promise.all([
        discordGet(`/guilds/${guildId}/roles`),
        discordGet("/users/@me"),
        discordGet(`/guilds/${guildId}`),
        discordGet(`/guilds/${guildId}/members/${userId}`),
    ]);
    if (!Array.isArray(rolesData) || rolesData.some(role => !role || typeof role.id !== "string" || !snowflake.test(role.id) ||
        typeof role.name !== "string" || !Number.isInteger(role.position) || typeof role.managed !== "boolean" ||
        typeof role.permissions !== "string" || !/^\d+$/.test(role.permissions))) throw new Error("Discord returned invalid roles");
    if (!botData || typeof botData !== "object" || !("id" in botData) || typeof botData.id !== "string" || !snowflake.test(botData.id) ||
        !guildData || typeof guildData !== "object" || !("owner_id" in guildData) || typeof guildData.owner_id !== "string" ||
        !snowflake.test(guildData.owner_id)) throw new Error("Discord returned invalid guild or bot data");
    const roles: DiscordRole[] = rolesData;
    const everyone = roles.find(role => role.id === guildId);
    if (!everyone) throw new Error("Discord returned no everyone role");
    const actorRoles = new Set(memberRoles(actorData));
    const botRoles = new Set(memberRoles(await discordGet(`/guilds/${guildId}/members/${botData.id}`)));
    const highest = (assigned: Set<string>) => roles.filter(role => role.id === guildId || assigned.has(role.id)).reduce(
        (a, b) => compareRoles(a, b) >= 0 ? a : b, everyone,
    );
    const actorHighest = highest(actorRoles);
    const botHighest = highest(botRoles);
    const botPermissions = roles.filter(role => role.id === guildId || botRoles.has(role.id))
        .reduce((bits, role) => bits | BigInt(role.permissions), 0n);
    const botCanManage = (botPermissions & (administrator | manageRoles)) !== 0n;
    const manageable = roles.filter(role => role.id !== guildId && !role.managed && botCanManage &&
        compareRoles(botHighest, role) > 0 && (owner || compareRoles(actorHighest, role) > 0))
        .sort((a, b) => compareRoles(b, a)).map(({ id, name }) => ({ id, name }));
    return {
        canManage: true,
        botCanManage,
        roles: manageable,
        async canManageMember(targetId: string): Promise<boolean> {
            if (targetId === guildData.owner_id) return false;
            const target = new Set(memberRoles(await discordGet(`/guilds/${guildId}/members/${targetId}`)));
            return owner || compareRoles(actorHighest, highest(target)) > 0;
        },
    };
}
