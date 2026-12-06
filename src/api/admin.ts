import { json, Router, type RequestHandler } from "express";
import { loadSession } from "../web/auth.js";
import { botInviteUrl } from "../web/discordInvite.js";
import { defaultLevelFormula, defaultMessageFormula, validateGuildFormula } from "../game/guilds/guildFormula.js";
import { getGuildLevelSettings, saveGuildLevelSettings } from "../game/guilds/guildLevelStorage.js";
import { editGuildLevelPlayer, listGuildLevelPlayers, InvalidGuildProgressError, type GuildLevelPlayer } from "../game/guilds/guildLevelStorage.js";
import { addGuildReward, listGuildRewards, removeGuildReward, GuildRewardPermissionError } from "../game/guilds/guildRewardStorage.js";
import { guildRoleAccess } from "./guildRoles.js";

const router = Router();
const pageSize = 200;
const manageGuild = 1n << 5n;
const administrator = 1n << 3n;

interface DiscordGuild {
    id: string;
    name: string;
    icon?: string | null;
    owner?: boolean;
    permissions?: string;
}

class DiscordRequestError extends Error {
    constructor(readonly status: number, readonly userToken: boolean) {
        super(`Discord guild request failed (${status})`);
    }
}

async function guilds(authorization: string, userToken: boolean, findId?: string): Promise<DiscordGuild[]> {
    const result: DiscordGuild[] = [];
    let after: string | undefined;
    do {
        const url = new URL("https://discord.com/api/v10/users/@me/guilds");
        url.searchParams.set("limit", String(pageSize));
        if (after) url.searchParams.set("after", after);
        const response = await fetch(url, { headers: { Authorization: authorization } });
        if (!response.ok) throw new DiscordRequestError(response.status, userToken);
        const page: unknown = await response.json();
        if (!Array.isArray(page) || page.length > pageSize || page.some(guild =>
            !guild || typeof guild.id !== "string" || !/^\d+$/.test(guild.id) ||
            (userToken && (typeof guild.name !== "string" ||
            (guild.icon != null && (typeof guild.icon !== "string" || !/^(?:a_)?[a-f0-9]{32}$/.test(guild.icon))) ||
            typeof guild.permissions !== "string" || !/^\d+$/.test(guild.permissions)))
        )) {
            throw new Error("Discord returned an invalid guild list");
        }
        result.push(...page);
        if (findId && page.some(guild => guild.id === findId)) return result;
        const next = page.length === pageSize ? page[page.length - 1].id : undefined;
        if (next && after && BigInt(next) <= BigInt(after)) {
            throw new Error("Discord guild pagination did not advance");
        }
        after = next;
    } while (after);
    return result;
}

router.get(["/guilds", "/guilds/:guildId"], async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const user = await loadSession(request.headers.cookie);
    if (!user) {
        response.status(401).json({ error: "Login required." });
        return;
    }
    if (!user.discordAccessToken) {
        response.status(403).json({ error: "Please sign in again to grant access to your servers.", reconnect: true });
        return;
    }
    const guildId = request.params.guildId;
    if (guildId !== undefined && (typeof guildId !== "string" || !/^\d{1,20}$/.test(guildId))) {
        response.status(404).json({ error: "Server not found or you no longer have access." });
        return;
    }
    try {
        const userGuilds = await guilds(`Bearer ${user.discordAccessToken}`, true);
        const servers = userGuilds.filter(guild => {
            const permissions = BigInt(guild.permissions!);
            return guild.owner === true || (permissions & (manageGuild | administrator)) !== 0n;
        }).map(({ id, name, icon }) => ({
            id,
            name,
            iconUrl: icon
                ? `https://cdn.discordapp.com/icons/${id}/${icon}.${icon.startsWith("a_") ? "gif" : "png"}?size=128`
                : null,
        }));
        if (guildId) {
            const server = servers.find(guild => guild.id === guildId);
            if (!server) {
                response.status(404).json({ error: "Server not found or you no longer have access." });
                return;
            }
            const botToken = process.env.DISCORD_TOKEN;
            if (!botToken) {
                console.error("Cannot check admin server membership: DISCORD_TOKEN is not configured");
                response.status(503).json({ error: "Could not check whether the bot is in this server." });
                return;
            }
            const botGuilds = await guilds(`Bot ${botToken}`, false, guildId);
            const botInstalled = botGuilds.some(guild => guild.id === guildId);
            const inviteUrl = botInstalled ? null : botInviteUrl(process.env.DISCORD_CLIENT_ID, guildId);
            if (!botInstalled && !inviteUrl) {
                console.error("Cannot create bot invite: DISCORD_CLIENT_ID is not configured");
                response.status(503).json({ error: "The bot invite is unavailable." });
                return;
            }
            response.json({ server, botInstalled, inviteUrl });
        } else {
            response.json({ servers });
        }
    } catch (error) {
        if (error instanceof DiscordRequestError && error.userToken && (error.status === 401 || error.status === 403)) {
            response.status(403).json({ error: "Discord access expired or was revoked. Please sign in again.", reconnect: true });
            return;
        }
        console.error("Could not load admin servers:", error);
        response.status(502).json({ error: "Could not load servers from Discord. Please try again later." });
    }
});

const requireGuildManager: RequestHandler = async (request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    try {
        const user = await loadSession(request.headers.cookie);
        if (!user) {
            response.status(401).json({ error: "Login required." });
            return;
        }
        if (!user.discordAccessToken) {
            response.status(403).json({ error: "Please sign in again to grant access to your servers.", reconnect: true });
            return;
        }
        const id = request.params.guildId;
        if (typeof id !== "string" || !/^\d{1,20}$/.test(id)) {
            response.status(404).json({ error: "Server not found or you no longer have access." });
            return;
        }
        const userGuilds = await guilds(`Bearer ${user.discordAccessToken}`, true);
        const guild = userGuilds.find(item => item.id === id);
        if (!guild || !(guild.owner || (BigInt(guild.permissions!) & (manageGuild | administrator)) !== 0n)) {
            response.status(404).json({ error: "Server not found or you no longer have access." });
            return;
        }
        response.locals.guildId = id;
        response.locals.userId = user.id;
        response.locals.guildPermissions = guild.permissions;
        response.locals.guildOwner = guild.owner === true;
        next();
    } catch (error) {
        if (error instanceof DiscordRequestError && error.userToken && (error.status === 401 || error.status === 403)) {
            response.status(403).json({ error: "Discord access expired or was revoked. Please sign in again.", reconnect: true });
            return;
        }
        console.error("Could not authorize server settings:", error);
        response.status(502).json({ error: "Could not verify server access with Discord." });
    }
};

async function guildTextChannels(guildId: string, userId: string, permissions: string, owner: boolean): Promise<{ id: string; name: string }[]> {
    const token = process.env.DISCORD_TOKEN;
    if (!token) throw new Error("DISCORD_TOKEN is not configured");
    const headers = { Authorization: `Bot ${token}` };
    const response = await fetch(`https://discord.com/api/v10/guilds/${guildId}/channels`, { headers });
    if (!response.ok) throw new Error(`Discord channel request failed (${response.status})`);
    const data: unknown = await response.json();
    if (!Array.isArray(data) || data.some(channel =>
        !channel || typeof channel.id !== "string" || !/^\d{1,20}$/.test(channel.id) ||
        typeof channel.type !== "number" || typeof channel.name !== "string"
    )) throw new Error("Discord returned an invalid channel list");
    const textChannels = data.filter(channel => channel.type === 0 || channel.type === 5);
    const basePermissions = BigInt(permissions);
    if (owner || (basePermissions & administrator) !== 0n) {
        return textChannels.map(({ id, name }) => ({ id, name }));
    }
    const memberResponse = await fetch(`https://discord.com/api/v10/guilds/${guildId}/members/${userId}`, { headers });
    if (!memberResponse.ok) throw new Error(`Discord member request failed (${memberResponse.status})`);
    const member: unknown = await memberResponse.json();
    if (!member || typeof member !== "object" || !("roles" in member) || !Array.isArray(member.roles) ||
        member.roles.some(role => typeof role !== "string" || !/^\d{1,20}$/.test(role))) {
        throw new Error("Discord returned invalid member roles");
    }
    const roles = new Set(member.roles);
    return textChannels.filter(channel => {
        if (!Array.isArray(channel.permission_overwrites) || channel.permission_overwrites.some((overwrite: unknown) =>
            !overwrite || typeof overwrite !== "object" || !("id" in overwrite) || typeof overwrite.id !== "string" ||
            !/^\d{1,20}$/.test(overwrite.id) || !("type" in overwrite) || (overwrite.type !== 0 && overwrite.type !== 1) ||
            !("allow" in overwrite) || typeof overwrite.allow !== "string" || !/^\d+$/.test(overwrite.allow) ||
            !("deny" in overwrite) || typeof overwrite.deny !== "string" || !/^\d+$/.test(overwrite.deny)
        )) throw new Error("Discord returned invalid channel permissions");
        let effective = basePermissions;
        let roleAllow = 0n;
        let roleDeny = 0n;
        let memberAllow = 0n;
        let memberDeny = 0n;
        for (const overwrite of channel.permission_overwrites) {
            if (overwrite.type === 0 && overwrite.id === guildId) {
                effective = (effective & ~BigInt(overwrite.deny)) | BigInt(overwrite.allow);
            } else if (overwrite.type === 0 && roles.has(overwrite.id)) {
                roleAllow |= BigInt(overwrite.allow);
                roleDeny |= BigInt(overwrite.deny);
            } else if (overwrite.type === 1 && overwrite.id === userId) {
                memberAllow |= BigInt(overwrite.allow);
                memberDeny |= BigInt(overwrite.deny);
            }
        }
        effective = ((effective & ~roleDeny) | roleAllow);
        effective = ((effective & ~memberDeny) | memberAllow);
        return (effective & (1n << 10n)) !== 0n;
    })
        .map(({ id, name }) => ({ id, name }));
}

router.get("/guilds/:guildId/settings", requireGuildManager, async (_request, response) => {
    try {
        const [settings, channels] = await Promise.all([
            getGuildLevelSettings(response.locals.guildId),
            guildTextChannels(response.locals.guildId, response.locals.userId, response.locals.guildPermissions, response.locals.guildOwner),
        ]);
        response.json({ settings, channels, defaultFormulas: { levelFormula: defaultLevelFormula, messageFormula: defaultMessageFormula } });
    } catch (error) {
        console.error("Could not load server settings:", error);
        response.status(502).json({ error: "Could not load server settings or channels." });
    }
});

router.post("/guilds/:guildId/settings", requireGuildManager, (request, response, next) => {
    if (!request.is("application/json") || request.get("X-Requested-With") !== "XMLHttpRequest") {
        response.status(400).json({ error: "Invalid request." });
        return;
    }
    next();
}, json({ limit: "4kb" }), async (request, response) => {
    const { enabled, channelId, levelFormula, messageFormula } = request.body ?? {};
    if (typeof enabled !== "boolean" ||
        (channelId !== null && (typeof channelId !== "string" || !/^\d{1,20}$/.test(channelId))) ||
        typeof levelFormula !== "string" || typeof messageFormula !== "string") {
        response.status(400).json({ error: "Invalid server settings." });
        return;
    }
    let existing;
    try {
        existing = await getGuildLevelSettings(response.locals.guildId);
    } catch (error) {
        console.error("Could not load server settings:", error);
        response.status(502).json({ error: "Could not load server settings." });
        return;
    }
    try {
        validateGuildFormula(levelFormula, "level", levelFormula === existing.levelFormula);
        validateGuildFormula(messageFormula, "message", messageFormula === existing.messageFormula);
    } catch (error) {
        response.status(400).json({ error: error instanceof Error ? error.message : "Invalid formula." });
        return;
    }
    try {
        const channels = await guildTextChannels(response.locals.guildId, response.locals.userId, response.locals.guildPermissions, response.locals.guildOwner);
        if (channelId && !channels.some(channel => channel.id === channelId)) {
            response.status(400).json({ error: "Choose a text or announcement channel in this server." });
            return;
        }
        await saveGuildLevelSettings(response.locals.guildId, { enabled, channelId, levelFormula, messageFormula });
        response.json({ saved: true });
    } catch (error) {
        console.error("Could not save server settings:", error);
        response.status(502).json({ error: "Could not save server settings." });
    }
});

const requireJson: RequestHandler = (request, response, next) => {
    if (!request.is("application/json") || request.get("X-Requested-With") !== "XMLHttpRequest") {
        response.status(400).json({ error: "Invalid request." });
        return;
    }
    next();
};

router.get("/guilds/:guildId/management", requireGuildManager, async (_request, response) => {
    try {
        const [access, rewards] = await Promise.all([
            guildRoleAccess(response.locals.guildId, response.locals.userId, response.locals.guildPermissions, response.locals.guildOwner),
            listGuildRewards(response.locals.guildId),
        ]);
        response.json({ roles: access.roles, canManage: access.canManage, botCanManage: access.botCanManage, rewards });
    } catch (error) {
        console.error("Could not load server reward management:", error);
        response.status(502).json({ error: "Could not load roles and rewards." });
    }
});

router.get("/guilds/:guildId/players", requireGuildManager, async (request, response) => {
    const page = request.query.page === undefined ? 0 : Number(request.query.page);
    if (!Number.isSafeInteger(page) || page < 0 || page > 100_000) {
        response.status(400).json({ error: "Invalid page." });
        return;
    }
    try {
        response.json(await listGuildLevelPlayers(response.locals.guildId, page * 20));
    } catch (error) {
        console.error("Could not load server leaderboard:", error);
        response.status(500).json({ error: "Could not load server leaderboard." });
    }
});

router.post("/guilds/:guildId/rewards", requireGuildManager, requireJson, json({ limit: "4kb" }), async (request, response) => {
    const { prestige, level, roleId } = request.body ?? {};
    if ((prestige !== null && (!Number.isInteger(prestige) || prestige < 0 || prestige > 27)) ||
        (level !== null && (!Number.isInteger(level) || level < 1 || level > 2147483647)) ||
        (prestige === null && level === null) ||
        (prestige !== null && level !== null && level > 10 * 2 ** prestige) ||
        typeof roleId !== "string" || !/^\d{1,20}$/.test(roleId)) {
        response.status(400).json({ error: "Choose a reachable prestige and/or level and a role." });
        return;
    }
    try {
        const access = await guildRoleAccess(response.locals.guildId, response.locals.userId, response.locals.guildPermissions, response.locals.guildOwner);
        if (!access.canManage || !access.roles.some(role => role.id === roleId)) {
            response.status(403).json({ error: "You and the bot must be able to manage the selected role." });
            return;
        }
        await addGuildReward(response.locals.guildId, prestige, level, roleId);
        response.json({ saved: true });
    } catch (error) {
        console.error("Could not add server reward:", error);
        response.status(500).json({ error: "Could not add server reward." });
    }
});

router.post("/guilds/:guildId/rewards/:rewardId/remove", requireGuildManager, requireJson, json({ limit: "4kb" }), async (request, response) => {
    const id = request.params.rewardId;
    if (typeof id !== "string" || !/^\d{1,18}$/.test(id)) {
        response.status(400).json({ error: "Invalid reward." });
        return;
    }
    try {
        const [access, rewards] = await Promise.all([
            guildRoleAccess(response.locals.guildId, response.locals.userId, response.locals.guildPermissions, response.locals.guildOwner),
            listGuildRewards(response.locals.guildId),
        ]);
        const reward = rewards.find(item => item.id === id);
        if (!reward) {
            response.status(404).json({ error: "Reward not found." });
        } else if (!access.canManage) {
            response.status(403).json({ error: "Manage Roles permission is required." });
        } else {
            response.json({ removed: await removeGuildReward(response.locals.guildId, id) });
        }
    } catch (error) {
        console.error("Could not remove server reward:", error);
        response.status(500).json({ error: "Could not remove server reward." });
    }
});

function validPlayer(value: unknown, userId: string): value is GuildLevelPlayer {
    if (!value || typeof value !== "object") return false;
    const player = value as Partial<GuildLevelPlayer>;
    return player.userId === userId && Number.isInteger(player.prestige) && player.prestige! >= 0 && player.prestige! <= 27 &&
        Number.isInteger(player.level) && player.level! >= 1 && player.level! <= 2147483647 &&
        Number.isSafeInteger(player.experience) && player.experience! >= 0;
}

router.post("/guilds/:guildId/players/:userId", requireGuildManager, requireJson, json({ limit: "4kb" }), async (request, response) => {
    const userId = request.params.userId;
    if (typeof userId !== "string" || !/^\d{1,20}$/.test(userId) ||
        !validPlayer(request.body?.before, userId) || !validPlayer(request.body?.after, userId)) {
        response.status(400).json({ error: "Invalid member progression." });
        return;
    }
    const before: GuildLevelPlayer = request.body.before;
    const after: GuildLevelPlayer = request.body.after;
    try {
        const access = await guildRoleAccess(response.locals.guildId, response.locals.userId, response.locals.guildPermissions, response.locals.guildOwner);
        if (!access.canManage || !await access.canManageMember(userId)) {
            response.status(403).json({ error: "You need Manage Roles and must outrank this member." });
            return;
        }
        const saved = await editGuildLevelPlayer(response.locals.guildId, before, after, new Set(access.roles.map(role => role.id)));
        if (!saved) {
            response.status(409).json({ error: "Progress changed. Refresh the leaderboard and try again." });
            return;
        }
        response.json({ saved: true });
    } catch (error) {
        if (error instanceof InvalidGuildProgressError) {
            response.status(400).json({ error: error.message });
            return;
        }
        if (error instanceof GuildRewardPermissionError) {
            response.status(403).json({ error: error.message });
            return;
        }
        console.error("Could not edit server progression:", error);
        response.status(500).json({ error: "Could not edit server progression." });
    }
});

export default router;
