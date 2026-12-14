import Player from "../../classes/Player.js";

export interface ProfileBadges {
    developer: boolean;
    artist: boolean;
    moneyRank: number | null;
    xpRank: number | null;
}

export function profileRoleBadges(userId: string): Pick<ProfileBadges, "developer" | "artist"> {
    const developerId = process.env.DEVELOPER_ID?.trim();
    const artistId = process.env.ARTIST_ID?.trim();
    return {
        developer: Boolean(developerId && userId === developerId),
        artist: Boolean(artistId && userId === artistId),
    };
}

export async function getProfileBadges(userId: string): Promise<ProfileBadges> {
    const players = await Player.findAll();
    const rank = (metric: "balance" | "experience"): number | null => {
        const index = [...players].sort((a, b) => b[metric] - a[metric] || a.id.localeCompare(b.id))
            .findIndex(player => player.id === userId);
        return index >= 0 && index < 3 ? index + 1 : null;
    };
    return { ...profileRoleBadges(userId), moneyRank: rank("balance"), xpRank: rank("experience") };
}
