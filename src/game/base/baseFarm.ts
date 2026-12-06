import type { PoolClient } from "pg";
import { Rarity } from "../../resources/rarities.js";

export const farmFields = 4;
export const feedPerBreedingAttempt = 2;

type Seed = { rarity: Rarity; name: string; cost: number; minutes: number; minFeed: number; maxFeed: number };
const seed = (rarity: Rarity, cost: number, minutes: number, minFeed: number, maxFeed: number): Seed =>
    ({ rarity, name: `${rarity} Seed`, cost, minutes, minFeed, maxFeed });

// Higher rarities cost more and grow longer, but yield more feed per field.
export const farmSeeds = {
    seed_common: seed(Rarity.Common, 140, 30, 1, 1),
    seed_uncommon: seed(Rarity.Uncommon, 250, 60, 1, 2),
    seed_rare: seed(Rarity.Rare, 430, 120, 2, 3),
    seed_epic: seed(Rarity.Epic, 720, 240, 2, 4),
    seed_legendary: seed(Rarity.Legendary, 1_150, 480, 3, 5),
    seed_mythic: seed(Rarity.Mythic, 1_700, 960, 3, 6),
    seed_eternal: seed(Rarity.Eternal, 2_600, 1_440, 4, 7),
} as const satisfies Record<string, Seed>;
export type SeedKey = keyof typeof farmSeeds;

export function isSeedKey(key: unknown): key is SeedKey {
    return typeof key === "string" && Object.hasOwn(farmSeeds, key);
}

type Field = { field: number; seed: SeedKey; ready_at: Date };

export async function readFarm(client: PoolClient, user: string, now: number) {
    const fields = (await client.query<Field>(
        "SELECT field, seed, ready_at FROM base_farm_fields WHERE player_id=$1 ORDER BY field", [user],
    )).rows;
    const feed = (await client.query<{ feed: number }>("SELECT feed FROM player_bases WHERE player_id=$1", [user])).rows[0]?.feed ?? 0;
    return {
        feed, fieldCount: farmFields, feedPerAttempt: feedPerBreedingAttempt, seeds: farmSeeds,
        fields: fields.filter(field => Object.hasOwn(farmSeeds, field.seed)).map(field => ({
            field: field.field, seed: field.seed, name: farmSeeds[field.seed].name,
            readyAt: field.ready_at.toISOString(), ready: field.ready_at.getTime() <= now,
        })),
    };
}

// Returns an error message, or null when the seed was planted.
export async function plantSeed(client: PoolClient, user: string, key: SeedKey, money: number, now: number): Promise<string | null> {
    const option = farmSeeds[key];
    const taken = new Set((await client.query<{ field: number }>(
        "SELECT field FROM base_farm_fields WHERE player_id=$1", [user],
    )).rows.map(row => row.field));
    const free = Array.from({ length: farmFields }, (_, index) => index + 1).find(field => !taken.has(field));
    if (!free) return "Every field is already planted. Harvest a ready crop first.";
    if (money < option.cost) return "Not enough money in your base vault.";
    await client.query("UPDATE player_bases SET money=money-$2 WHERE player_id=$1", [user, option.cost]);
    await client.query("INSERT INTO base_farm_fields (player_id,field,seed,ready_at) VALUES ($1,$2,$3,$4)",
        [user, free, key, new Date(now + option.minutes * 60_000)]);
    return null;
}

export async function harvestFarm(client: PoolClient, user: string, now: number): Promise<number | null> {
    const fields = (await client.query<Field>(
        "SELECT field, seed, ready_at FROM base_farm_fields WHERE player_id=$1 AND ready_at<=$2", [user, new Date(now)],
    )).rows.filter(field => Object.hasOwn(farmSeeds, field.seed));
    if (!fields.length) return null;
    let feed = 0;
    for (const field of fields) {
        const { minFeed, maxFeed } = farmSeeds[field.seed];
        feed += minFeed + Math.floor(Math.random() * (maxFeed - minFeed + 1));
    }
    await client.query("DELETE FROM base_farm_fields WHERE player_id=$1 AND field=ANY($2::smallint[])", [user, fields.map(field => field.field)]);
    await client.query("UPDATE player_bases SET feed=feed+$2 WHERE player_id=$1", [user, feed]);
    return feed;
}
