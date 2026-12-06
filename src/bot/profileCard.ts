import type Player from "../classes/Player.js";
import { getProfileCompanionInstances } from "../game/companions/companionInstances.js";
import type { ProfileCompanion } from "./ledgerImages.js";

export async function profileCardCompanions(player: Player): Promise<ProfileCompanion[]> {
    const equipped = player.equippedCompanions;
    const instances = equipped.length ? await getProfileCompanionInstances(player.id) : [];
    return equipped.map(key => {
        const instance = instances.find(copy => copy.key === key && copy.equipped);
        return { key, gender: instance?.gender, nickname: instance?.nickname };
    });
}
