import type { PoolClient } from "pg";
import type { Data } from "./classes/Player.js";
import { EffectOperation, getSkill, SkillEffect } from "./resources/skills.js";
import {
    companionIdentity, companionVariants, getCompanion, rollCompanionTraits,
    type CompanionStats, type CompanionVariant,
} from "./resources/companions.js";
import { companionInstanceColumns, companionInstanceFromRow, type InstanceRow } from "./companionInstances.js";

const intervalMs = 30 * 60_000;
const hourMs = 60 * 60_000;
const stats = ["HP", "DMG", "DEF", "SPD", "CRIT"] as const;
type Pair = { male_id: string; female_id: string; next_egg_at: Date | null; processed_at: Date };
type Egg = { id: string; key: string; gender: string; hp: number; dmg: number; def: number; spd: number; crit: number; ready_at: Date };
type Parent = ReturnType<typeof companionInstanceFromRow>;

export function breedingBonuses(data: Partial<Data>) {
    let eggChance = 0.25 + (data.prestigeBreedingChance ?? 0);
    let hatchDuration = data.prestigeHatchDurationMultiplier ?? 1;
    let potentialRolls = 0;
    for (const key of new Set(data.skills ?? [])) {
        const skill = getSkill(key);
        if (!skill || skill.operation === EffectOperation.Message) continue;
        if (skill.effect === SkillEffect.BreedingChance) eggChance = skill.skill(eggChance);
        if (skill.effect === SkillEffect.HatchDuration) hatchDuration = skill.skill(hatchDuration);
        if (skill.effect === SkillEffect.BreedingPotential) potentialRolls = skill.skill(potentialRolls);
    }
    return { eggChance: Math.min(1, eggChance), hatchDuration, potentialRolls };
}

async function loadBreedingBonuses(client: PoolClient, user: string) {
    const result = await client.query<{ data: Partial<Data> }>("SELECT data FROM players WHERE id=$1", [user]);
    if (!result.rows[0]) throw new Error("Breeding player not found");
    return breedingBonuses(result.rows[0].data);
}

function nextEggTime(now: number, chance: number): number {
    const attempts = chance >= 1 ? 1 : Math.floor(Math.log1p(-Math.random()) / Math.log1p(-chance)) + 1;
    return now + attempts * intervalMs;
}

export function breedTraits(male: Parent, female: Parent, potentialRolls = 0) {
    const a = companionIdentity(male.key);
    const b = companionIdentity(female.key);
    if (!a || !b || a.baseKey !== b.baseKey || male.gender !== "M" || female.gender !== "F") {
        throw new Error("Invalid breeding pair");
    }
    const variants = new Map<CompanionVariant, number>();
    for (const variant of [a.variant, b.variant]) {
        if (variant) variants.set(variant, (variants.get(variant) ?? 0) + 1);
    }
    let roll = Math.random();
    let key = a.baseKey;
    for (const [variant, count] of variants) {
        const chance = (count === 2 ? 2 : 0.5) / companionVariants[variant].denominator;
        if (roll < chance) { key = `${a.baseKey}~${variant}`; break; }
        roll -= chance;
    }
    const traits = rollCompanionTraits(key);
    const potential: Record<keyof CompanionStats, number> = { ...traits.potential };
    const shuffled = [...stats];
    for (let i = 0; i < 3; i++) {
        const index = i + Math.floor(Math.random() * (shuffled.length - i));
        [shuffled[i], shuffled[index]] = [shuffled[index], shuffled[i]];
        potential[shuffled[i]] = (Math.random() < 0.5 ? male : female).potential[shuffled[i]];
    }
    for (let roll = 0; roll < potentialRolls; roll++) {
        const extra = rollCompanionTraits(key).potential;
        for (const stat of shuffled.slice(3)) potential[stat] = Math.max(potential[stat], extra[stat]);
    }
    return { key, gender: traits.gender, potential };
}

async function getParents(client: PoolClient, user: string, ids: string[]): Promise<Parent[]> {
    const rows = await client.query<InstanceRow>(
        `SELECT ${companionInstanceColumns} FROM companion_instances WHERE base_player_id=$1 AND id::text=ANY($2::text[])`,
        [user, ids],
    );
    return rows.rows.map(companionInstanceFromRow);
}

export async function processBreeding(client: PoolClient, user: string, now: number): Promise<void> {
    const pair = (await client.query<Pair>(
        "SELECT male_id::text, female_id::text, next_egg_at, processed_at FROM base_breeding_pairs WHERE player_id=$1", [user],
    )).rows[0];
    const eggs = (await client.query<Egg>(
        `SELECT id::text, companion_key AS key, gender, hp,dmg,def,spd,crit,ready_at
         FROM base_eggs WHERE player_id=$1 ORDER BY ready_at,id`, [user],
    )).rows;
    if (!pair && !eggs.length) return;
    const bonuses = await loadBreedingBonuses(client, user);
    let cursor = pair?.processed_at.getTime() ?? now;
    const barn = (await client.query<{ ready_at: Date }>(
        "SELECT ready_at FROM base_buildings WHERE player_id=$1 AND kind='barn'", [user],
    )).rows[0];
    let count = (await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM companion_instances WHERE base_player_id=$1", [user],
    )).rows[0].count;
    const parents = pair ? await getParents(client, user, [pair.male_id, pair.female_id]) : [];
    const male = parents.find(parent => parent.id === pair?.male_id);
    const female = parents.find(parent => parent.id === pair?.female_id);
    if (pair && (!male || !female)) throw new Error("Breeding parents are missing from base storage");
    let nextEgg = pair?.next_egg_at?.getTime() ?? null;
    while (true) {
        const capacity = (time: number) => 5 + (barn && barn.ready_at.getTime() <= time ? 2 : 0);
        const hatch = eggs.find(egg => egg.ready_at.getTime() <= now && count < capacity(Math.max(cursor, egg.ready_at.getTime())));
        const hatchTime = hatch ? Math.max(cursor, hatch.ready_at.getTime()) : Infinity;
        const barnTime = barn && count < 7 && eggs.some(egg => egg.ready_at.getTime() <= now)
            && barn.ready_at.getTime() > cursor ? barn.ready_at.getTime() : Infinity;
        const eggTime = nextEgg === null ? Infinity : Math.max(cursor, nextEgg);
        const eventTime = Math.min(hatchTime, eggTime, barnTime);
        if (eventTime > now) break;
        cursor = eventTime;
        if (hatch && hatchTime === eventTime) {
            await client.query(
                `INSERT INTO companion_instances (companion_key,base_player_id,gender,hp,dmg,def,spd,crit,is_new)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE)`,
                [hatch.key, user, hatch.gender, hatch.hp, hatch.dmg, hatch.def, hatch.spd, hatch.crit],
            );
            await client.query("DELETE FROM base_eggs WHERE id::text=$1 AND player_id=$2", [hatch.id, user]);
            eggs.splice(eggs.indexOf(hatch), 1);
            count++;
            if (pair && nextEgg === null) nextEgg = nextEggTime(cursor, bonuses.eggChance);
        } else if (eggTime === eventTime && pair && male && female) {
            const child = breedTraits(male, female, bonuses.potentialRolls);
            const ready = new Date(cursor + Math.max(1, Math.round((2 + Math.floor(Math.random() * 167)) * hourMs * bonuses.hatchDuration)));
            const row = await client.query<Egg>(
                `INSERT INTO base_eggs (player_id,companion_key,gender,hp,dmg,def,spd,crit,ready_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
                 RETURNING id::text, companion_key AS key,gender,hp,dmg,def,spd,crit,ready_at`,
                [user, child.key, child.gender, child.potential.HP, child.potential.DMG, child.potential.DEF, child.potential.SPD, child.potential.CRIT, ready],
            );
            eggs.push(row.rows[0]);
            eggs.sort((a, b) => a.ready_at.getTime() - b.ready_at.getTime() || Number(a.id) - Number(b.id));
            nextEgg = eggs.length >= 2 ? null : nextEggTime(cursor, bonuses.eggChance);
        }
    }
    if (pair) {
        await client.query("UPDATE base_breeding_pairs SET next_egg_at=$2, processed_at=$3 WHERE player_id=$1",
            [user, nextEgg === null ? null : new Date(nextEgg), new Date(now)]);
    }
}

export async function readBreeding(client: PoolClient, user: string, now: number) {
    const pair = (await client.query<Pair>(
        "SELECT male_id::text, female_id::text, next_egg_at, processed_at FROM base_breeding_pairs WHERE player_id=$1", [user],
    )).rows[0];
    const eggs = (await client.query<{ id: string; ready_at: Date }>(
        "SELECT id::text, ready_at FROM base_eggs WHERE player_id=$1 ORDER BY ready_at,id", [user],
    )).rows;
    const successTime = pair?.next_egg_at?.getTime();
    const nextAttempt = successTime === undefined ? null
        : successTime - Math.max(0, Math.ceil((successTime - now) / intervalMs) - 1) * intervalMs;
    return {
        pair: pair ? {
            maleId: pair.male_id, femaleId: pair.female_id, paused: nextAttempt === null,
            nextAttemptAt: nextAttempt === null ? null : new Date(nextAttempt).toISOString(),
        } : null,
        eggs: eggs.map(egg => ({ id: egg.id, readyAt: egg.ready_at.toISOString() })),
    };
}

export async function assignBreedingPair(client: PoolClient, user: string, maleId: string, femaleId: string, now: number): Promise<string | null> {
    const parents = await getParents(client, user, [maleId, femaleId]);
    const male = parents.find(parent => parent.id === maleId);
    const female = parents.find(parent => parent.id === femaleId);
    if (!male || !female || male.gender !== "M" || female.gender !== "F") return "Select one male and one female companion in your base.";
    const maleIdentity = companionIdentity(male.key);
    const femaleIdentity = companionIdentity(female.key);
    if (!maleIdentity || !femaleIdentity || maleIdentity.baseKey !== femaleIdentity.baseKey || !getCompanion(male.key)) {
        return "Parents must be the same available species.";
    }
    const existing = await client.query("SELECT 1 FROM base_breeding_pairs WHERE player_id=$1", [user]);
    if (existing.rowCount) return "Remove your current breeding pair first.";
    const count = (await client.query<{ count: number }>("SELECT count(*)::int AS count FROM base_eggs WHERE player_id=$1", [user])).rows[0].count;
    const bonuses = await loadBreedingBonuses(client, user);
    await client.query(`INSERT INTO base_breeding_pairs (player_id,male_id,female_id,next_egg_at,processed_at)
        VALUES ($1,$2,$3,$4,$5)`, [user, male.id, female.id, count >= 2 ? null : new Date(nextEggTime(now, bonuses.eggChance)), new Date(now)]);
    return null;
}
