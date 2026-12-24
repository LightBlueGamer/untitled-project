import { getTopRanks } from "./rankings.js";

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
    return { ...profileRoleBadges(userId), ...await getTopRanks(userId) };
}
