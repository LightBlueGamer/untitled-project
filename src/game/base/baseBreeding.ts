import type { PoolClient } from "pg";
import { recordAssetAcquisition } from "../players/assetHighlights.js";
import { createEventNotification } from "../players/notifications.js";
import type { Data } from "../../classes/Player.js";
import { EffectOperation, getSkill, repeatableMultiplier, SkillEffect } from "../../resources/skills.js";
import {
    companionIdentity, companionMaleChance, companionVariants, getCompanion,
    type CompanionStats, type CompanionVariant,
} from "../../resources/companions.js";
import { companionInstanceColumns, companionInstanceFromRow, type InstanceRow } from "../companions/companionInstances.js";
import { feedPerBreedingAttempt } from "./baseFarm.js";

export const breedingCooldownMs = 5 * 60_000;
export const maxEggs = 2;
const minuteMs = 60_000;
const stats = ["HP", "DMG", "DEF", "SPD", "CRIT"] as const;
type Egg = { id: string; key: string; gender: string; hp: number; dmg: number; def: number; spd: number; crit: number; ready_at: Date; father_id: string | null; mother_id: string | null };
type Parent = ReturnType<typeof companionInstanceFromRow>;

export function breedingBonuses(data: Partial<Data>) {
    let eggChance = 0.5 + (data.prestigeBreedingChance ?? 0);
    let hatchDuration = data.prestigeHatchDurationMultiplier ?? 1;
    let potentialRolls = 0;
    for (const key of new Set(data.skills ?? [])) {
        const skill = getSkill(key);
        if (!skill || skill.repeatable || skill.operation === EffectOperation.Message) continue;
        if (skill.effect === SkillEffect.BreedingChance) eggChance = skill.skill(eggChance);
        if (skill.effect === SkillEffect.HatchDuration) hatchDuration = skill.skill(hatchDuration);
        if (skill.effect === SkillEffect.BreedingPotential) potentialRolls = skill.skill(potentialRolls);
    }
    hatchDuration *= repeatableMultiplier(data.skills ?? [], SkillEffect.HatchDuration);
    return { eggChance: Math.min(1, eggChance), hatchDuration, potentialRolls };
}

async function loadBreedingBonuses(client: PoolClient, user: string) {
    const result = await client.query<{ data: Partial<Data> }>("SELECT data FROM players WHERE id=$1", [user]);
    if (!result.rows[0]) throw new Error("Breeding player not found");
    return breedingBonuses(result.rows[0].data);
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
    const gender = Math.random() < companionMaleChance(key) ? "M" : "F";
    const potential: Record<keyof CompanionStats, number> = { ...male.potential };
    const shuffled = [...stats];
    for (let i = 0; i < 3; i++) {
        const index = i + Math.floor(Math.random() * (shuffled.length - i));
        [shuffled[i], shuffled[index]] = [shuffled[index], shuffled[i]];
        potential[shuffled[i]] = (Math.random() < 0.5 ? male : female).potential[shuffled[i]];
    }
    for (const stat of shuffled.slice(3)) {
        const rollPotential = () => {
            const parent = Math.random() < 0.5 ? male : female;
            const min = Math.max(1, parent.potential[stat] - 5);
            const max = Math.min(31, parent.potential[stat] + 5);
            return min + Math.floor(Math.random() * (max - min + 1));
        };
        potential[stat] = rollPotential();
        for (let roll = 0; roll < potentialRolls; roll++) {
            potential[stat] = Math.max(potential[stat], rollPotential());
        }
    }
    return { key, gender, potential };
}

async function getParents(client: PoolClient, user: string, ids: string[]): Promise<Parent[]> {
    const rows = await client.query<InstanceRow>(
        `SELECT ${companionInstanceColumns} FROM companion_instances WHERE base_player_id=$1 AND id::text=ANY($2::text[])`,
        [user, ids],
    );
    return rows.rows.map(companionInstanceFromRow);
}

export async function processBreeding(client: PoolClient, user: string, now: number): Promise<void> {
    const eggs = (await client.query<Egg>(
        `SELECT id::text, companion_key AS key, gender, hp,dmg,def,spd,crit,ready_at, father_id::text, mother_id::text
         FROM base_eggs WHERE player_id=$1 ORDER BY ready_at,id`, [user],
    )).rows;
    if (!eggs.some(egg => egg.ready_at.getTime() <= now)) return;
    const barn = (await client.query<{ ready_at: Date }>(
        "SELECT ready_at FROM base_buildings WHERE player_id=$1 AND kind='barn'", [user],
    )).rows[0];
    let count = (await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM companion_instances WHERE base_player_id=$1", [user],
    )).rows[0].count;
    let cursor = 0;
    const capacity = (time: number) => 5 + (barn && barn.ready_at.getTime() <= time ? 2 : 0);
    while (true) {
        const hatch = eggs.find(egg => egg.ready_at.getTime() <= now && count < capacity(Math.max(cursor, egg.ready_at.getTime())));
        const hatchTime = hatch ? Math.max(cursor, hatch.ready_at.getTime()) : Infinity;
        const barnTime = barn && count < 7 && eggs.some(egg => egg.ready_at.getTime() <= now)
            && barn.ready_at.getTime() > cursor ? barn.ready_at.getTime() : Infinity;
        const eventTime = Math.min(hatchTime, barnTime);
        if (eventTime > now) break;
        cursor = eventTime;
        if (hatch && hatchTime === eventTime) {
            await client.query(
                `INSERT INTO companion_instances (companion_key,base_player_id,gender,hp,dmg,def,spd,crit,is_new,father_id,mother_id)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE,$9,$10)`,
                [hatch.key, user, hatch.gender, hatch.hp, hatch.dmg, hatch.def, hatch.spd, hatch.crit, hatch.father_id, hatch.mother_id],
            );
            await recordAssetAcquisition(client, "companion", hatch.key, user);
            await createEventNotification(client, user, "egg_hatched", "An egg hatched",
                `Your ${getCompanion(hatch.key)?.name ?? hatch.key} egg hatched in your base.`, "/profile?tab=base");
            await client.query("DELETE FROM base_eggs WHERE id::text=$1 AND player_id=$2", [hatch.id, user]);
            eggs.splice(eggs.indexOf(hatch), 1);
            count++;
        }
    }
}

export async function readBreeding(client: PoolClient, user: string, _now?: number) {
    const eggs = (await client.query<{ id: string; key: string; ready_at: Date; father_id: string | null; mother_id: string | null }>(
        "SELECT id::text, companion_key AS key, ready_at, father_id::text, mother_id::text FROM base_eggs WHERE player_id=$1 ORDER BY ready_at,id", [user],
    )).rows;
    const parentIds = eggs.flatMap(egg => [egg.father_id, egg.mother_id]).filter((id): id is string => id !== null);
    const parents = parentIds.length ? (await client.query<{ id: string; key: string; nickname: string | null }>(
        "SELECT id::text, companion_key AS key, nickname FROM companion_instances WHERE id::text=ANY($1::text[])", [parentIds],
    )).rows : [];
    const parent = (id: string | null) => {
        if (!id) return null;
        const row = parents.find(entry => entry.id === id);
        return { id, name: row ? row.nickname ?? getCompanion(row.key)?.name ?? row.key : null };
    };
    return {
        eggs: eggs.map(egg => ({
            id: egg.id, name: `${getCompanion(egg.key)?.name ?? egg.key} Egg`, readyAt: egg.ready_at.toISOString(),
            father: parent(egg.father_id), mother: parent(egg.mother_id),
        })),
        pregnantIds: eggs.flatMap(egg => egg.mother_id ? [egg.mother_id] : []),
        feedPerAttempt: feedPerBreedingAttempt,
        cooldownMinutes: breedingCooldownMs / 60_000,
    };
}

export type BreedingAttempt = { error: string } | { success: boolean };

export async function attemptBreeding(client: PoolClient, user: string, maleId: string, femaleId: string, now: number): Promise<BreedingAttempt> {
    const parents = await getParents(client, user, [maleId, femaleId]);
    const male = parents.find(parent => parent.id === maleId);
    const female = parents.find(parent => parent.id === femaleId);
    if (!male || !female || male.gender !== "M" || female.gender !== "F") return { error: "Select one male and one female companion in your base." };
    const maleIdentity = companionIdentity(male.key);
    const femaleIdentity = companionIdentity(female.key);
    if (!maleIdentity || !femaleIdentity || maleIdentity.baseKey !== femaleIdentity.baseKey || !getCompanion(male.key)) {
        return { error: "Parents must be the same available species." };
    }
    const state = (await client.query<{ id: string; breed_ready_at: Date | null; pregnant: boolean }>(
        `SELECT i.id::text, i.breed_ready_at, EXISTS (SELECT 1 FROM base_eggs g WHERE g.mother_id=i.id) AS pregnant
         FROM companion_instances i WHERE i.id::text=ANY($1::text[]) FOR UPDATE`, [[maleId, femaleId]],
    )).rows;
    const female_ = state.find(row => row.id === femaleId);
    if (female_?.pregnant) return { error: "That female is pregnant and cannot be bred until her egg hatches." };
    const resting = state.find(row => row.breed_ready_at && row.breed_ready_at.getTime() > now);
    if (resting) return { error: `${resting.id === maleId ? "The male" : "The female"} is resting after a recent attempt. Try again later.` };
    const eggCount = (await client.query<{ count: number }>("SELECT count(*)::int AS count FROM base_eggs WHERE player_id=$1", [user])).rows[0].count;
    if (eggCount >= maxEggs) return { error: "Your hatchery already holds two eggs." };
    const paid = await client.query("UPDATE player_bases SET feed=feed-$2 WHERE player_id=$1 AND feed>=$2", [user, feedPerBreedingAttempt]);
    if (!paid.rowCount) return { error: `Breeding needs ${feedPerBreedingAttempt} Companion Feed. Harvest more on your farm.` };
    const bonuses = await loadBreedingBonuses(client, user);
    await client.query("UPDATE companion_instances SET breed_ready_at=$2 WHERE id::text=ANY($1::text[])",
        [[maleId, femaleId], new Date(now + breedingCooldownMs)]);
    if (Math.random() >= bonuses.eggChance) return { success: false };
    const child = breedTraits(male, female, bonuses.potentialRolls);
    const ready = new Date(now + Math.max(1, Math.round((30 + Math.floor(Math.random() * 1411)) * minuteMs * bonuses.hatchDuration)));
    await client.query(
        `INSERT INTO base_eggs (player_id,companion_key,gender,hp,dmg,def,spd,crit,ready_at,father_id,mother_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [user, child.key, child.gender, child.potential.HP, child.potential.DMG, child.potential.DEF, child.potential.SPD, child.potential.CRIT, ready, maleId, femaleId],
    );
    return { success: true };
}
