import Player, { type Data } from "../classes/Player.js";
import { getCache, getPool } from "../core/database.js";
import { getCompanion } from "../resources/companions.js";

const activityWindowMs = 5 * 60 * 1000;
const auraCap = 5;
const channelKey = (channelId: string) => `companion:aura:${channelId}`;

export async function recordCompanionActivity(channelId: string, playerId: string): Promise<void> {
    const now = Date.now();
    const key = channelKey(channelId);
    await getCache().multi()
        .zRemRangeByScore(key, "-inf", now - activityWindowMs)
        .zAdd(key, { score: now, value: playerId })
        .expire(key, activityWindowMs / 1000)
        .exec();
}

export async function getCompanionAura(channelId: string): Promise<number> {
    const active = await getCache().zRangeByScore(channelKey(channelId), `(${Date.now() - activityWindowMs}`, "+inf");
    if (!active.length) return 1;
    const result = await getPool().query<{ id: string; data: Partial<Data> }>(
        "SELECT id, data FROM players WHERE id = ANY($1::text[])", [active],
    );
    let multiplier = 1;
    for (const row of result.rows) {
        const player = new Player(row.id, row.id, row.data);
        for (const key of player.equippedCompanions) {
            const bonus = getCompanion(key)?.bonus;
            if (bonus?.type === "rareEncounterWeightMultiplier") {
                multiplier *= bonus.multiplier;
                if (multiplier >= auraCap) return auraCap;
            }
        }
    }
    return multiplier;
}
