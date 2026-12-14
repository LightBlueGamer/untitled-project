import { Rarity, raritySelectionWeights } from "./rarities.js";
import { createAdditionalCompanions } from "./additionalCompanions.js";

export interface CompanionStats {
    readonly HP: number;
    readonly DMG: number;
    readonly DEF: number;
    readonly SPD: number;
    readonly CRIT: number;
}

export type CompanionGender = "M" | "F";

export interface CompanionTraits {
    readonly gender: CompanionGender;
    readonly potential: CompanionStats;
}

export function companionPotentialStats(stats: CompanionStats, potential: CompanionStats): CompanionStats {
    const adjusted = (stat: keyof CompanionStats) => {
        const value = potential[stat];
        if (!Number.isInteger(value) || value < 1 || value > 31) throw new Error(`Invalid ${stat} Potential`);
        return Math.round(stats[stat] * (100 + value - 1) / 100);
    };
    return { HP: adjusted("HP"), DMG: adjusted("DMG"), DEF: adjusted("DEF"), SPD: adjusted("SPD"), CRIT: adjusted("CRIT") };
}

const maleGenderChances: Readonly<Record<string, number>> = {
    bramblebee: 0.10,
    runesphinx: 0.25,
    prismoth: 0.75,
    coinling: 0.90,
    dawnphoenix: 0.01,
    originwyrm: 0.99,
};

export function companionMaleChance(key: string): number {
    const identity = companionIdentity(key);
    if (!identity) throw new Error(`Unknown companion: ${key}`);
    return maleGenderChances[identity.baseKey] ?? 0.5;
}

export function rollCompanionTraits(key: string, random: () => number = Math.random): CompanionTraits {
    return rollTraits(companionMaleChance(key), random);
}

export function rollRetiredCompanionTraits(random: () => number = Math.random): CompanionTraits {
    return rollTraits(0.5, random);
}

function rollTraits(maleChance: number, random: () => number): CompanionTraits {
    const roll = () => {
        const value = random();
        if (!Number.isFinite(value) || value < 0 || value >= 1) throw new Error("Invalid companion trait roll");
        return value;
    };
    const potential = () => Math.floor(Math.log1p(-roll() * (1 - 0.75 ** 31)) / Math.log(0.75)) + 1;
    return {
        gender: roll() < maleChance ? "M" : "F",
        potential: { HP: potential(), DMG: potential(), DEF: potential(), SPD: potential(), CRIT: potential() },
    };
}

export type CompanionBonus =
    | { readonly type: "experienceMultiplier"; readonly multiplier: number }
    | { readonly type: "balanceMultiplier"; readonly multiplier: number }
    | { readonly type: "casinoPayoutMultiplier"; readonly multiplier: number }
    | { readonly type: "experienceFlat"; readonly amount: number }
    | { readonly type: "balanceFlat"; readonly amount: number }
    | { readonly type: "skillPointsFlat"; readonly amount: number }
    | { readonly type: "rareEncounterWeightMultiplier"; readonly multiplier: number };

export type CompanionFoodChainType = "prey" | "predator";
export type CompanionElement = "fire" | "water" | "earth" | "plants" | "electricity" | "air";

export interface Companion {
    readonly name: string;
    readonly lore: string;
    readonly abilityDescription: string;
    readonly description: string;
    readonly stats: CompanionStats;
    readonly bonus: CompanionBonus;
    readonly rarity: Rarity;
    readonly chanceWeight: number;
    readonly foodChainType: CompanionFoodChainType | null;
    readonly elements: readonly CompanionElement[];
}

type CompanionDefinition = Omit<Companion, "description" | "foodChainType" | "elements"> & {
    readonly foodChainType?: CompanionFoodChainType | null;
    readonly elements?: readonly CompanionElement[];
};

function defineCompanion(companion: CompanionDefinition): Companion {
    return {
        ...companion,
        foodChainType: companion.foodChainType ?? null,
        elements: companion.elements ?? [],
        description: `${companion.lore} ${companion.abilityDescription}`,
    };
}

const catalog: Record<string, Companion> = {
    mossprout: defineCompanion({
        name: "Mossprout",
        lore: "A curious seedling that grows brighter as its trainer learns.",
        abilityDescription: "Grants 5% more XP.",
        stats: { HP: 45, DMG: 12, DEF: 18, SPD: 16, CRIT: 3 },
        bonus: { type: "experienceMultiplier", multiplier: 1.05 },
        rarity: Rarity.Common,
        chanceWeight: 100,
    }),
    coinling: defineCompanion({
        name: "Coinling",
        lore: "A shiny little scavenger that collects loose change.",
        abilityDescription: "Grants 5% more money.",
        stats: { HP: 38, DMG: 14, DEF: 12, SPD: 22, CRIT: 5 },
        bonus: { type: "balanceMultiplier", multiplier: 1.05 },
        rarity: Rarity.Common,
        chanceWeight: 85,
    }),
    sparkit: defineCompanion({
        name: "Sparkit",
        lore: "A restless spark with a knack for inspiring its trainer.",
        abilityDescription: "Adds 4 XP to rewards.",
        stats: { HP: 42, DMG: 24, DEF: 10, SPD: 28, CRIT: 7 },
        bonus: { type: "experienceFlat", amount: 4 },
        rarity: Rarity.Uncommon,
        chanceWeight: 100,
    }),
    burrowbuck: defineCompanion({
        name: "Burrowbuck",
        lore: "A treasure-sniffing burrower that shares its finds.",
        abilityDescription: "Adds $12 to money rewards.",
        stats: { HP: 55, DMG: 19, DEF: 23, SPD: 20, CRIT: 4 },
        bonus: { type: "balanceFlat", amount: 12 },
        rarity: Rarity.Uncommon,
        chanceWeight: 85,
    }),
    glimmerfox: defineCompanion({
        name: "Glimmerfox",
        lore: "Its glowing tracks lead to unusual creatures.",
        abilityDescription: "Multiplies Rare-or-higher encounter weights by 1.25.",
        stats: { HP: 57, DMG: 28, DEF: 20, SPD: 38, CRIT: 10 },
        bonus: { type: "rareEncounterWeightMultiplier", multiplier: 1.25 },
        rarity: Rarity.Rare,
        chanceWeight: 100,
    }),
    runowl: defineCompanion({
        name: "Runowl",
        lore: "A patient keeper of forgotten lessons.",
        abilityDescription: "Grants one extra skill point per level.",
        stats: { HP: 65, DMG: 30, DEF: 27, SPD: 29, CRIT: 8 },
        bonus: { type: "skillPointsFlat", amount: 1 },
        rarity: Rarity.Epic,
        chanceWeight: 100,
    }),
    solmane: defineCompanion({
        name: "Solmane",
        lore: "A radiant guardian whose warmth accelerates training.",
        abilityDescription: "Grants 15% more XP.",
        stats: { HP: 90, DMG: 48, DEF: 42, SPD: 45, CRIT: 12 },
        bonus: { type: "experienceMultiplier", multiplier: 1.15 },
        rarity: Rarity.Legendary,
        chanceWeight: 100,
    }),
    prismoth: defineCompanion({
        name: "Prismoth",
        lore: "A wandering moth that reveals hidden trails.",
        abilityDescription: "Multiplies Rare-or-higher encounter weights by 1.5.",
        stats: { HP: 80, DMG: 45, DEF: 35, SPD: 60, CRIT: 16 },
        bonus: { type: "rareEncounterWeightMultiplier", multiplier: 1.5 },
        rarity: Rarity.Mythic,
        chanceWeight: 100,
    }),
    auroragon: defineCompanion({
        name: "Auroragon",
        lore: "An ancient sky dragon whose presence attracts fortune.",
        abilityDescription: "Grants 25% more money.",
        stats: { HP: 120, DMG: 70, DEF: 60, SPD: 55, CRIT: 18 },
        bonus: { type: "balanceMultiplier", multiplier: 1.25 },
        rarity: Rarity.Eternal,
        chanceWeight: 100,
    }),
    pebblepup: defineCompanion({
        name: "Pebblepup",
        lore: "A playful stone pup that finds spare coins.",
        abilityDescription: "Adds $5 to money rewards.",
        stats: { HP: 52, DMG: 15, DEF: 25, SPD: 14, CRIT: 3 },
        bonus: { type: "balanceFlat", amount: 5 },
        rarity: Rarity.Common,
        chanceWeight: 75,
    }),
    dewkip: defineCompanion({
        name: "Dewkip",
        lore: "A small pond wanderer that keeps its trainer focused.",
        abilityDescription: "Grants 3% more XP.",
        stats: { HP: 48, DMG: 13, DEF: 16, SPD: 23, CRIT: 4 },
        bonus: { type: "experienceMultiplier", multiplier: 1.03 },
        rarity: Rarity.Common,
        chanceWeight: 70,
    }),
    bramblet: defineCompanion({
        name: "Bramblet",
        lore: "A thorny companion with a knack for finding treats.",
        abilityDescription: "Grants 8% more money.",
        stats: { HP: 54, DMG: 23, DEF: 28, SPD: 17, CRIT: 6 },
        bonus: { type: "balanceMultiplier", multiplier: 1.08 },
        rarity: Rarity.Uncommon,
        chanceWeight: 75,
    }),
    starglider: defineCompanion({
        name: "Starglider",
        lore: "A night glider that charts hidden trails.",
        abilityDescription: "Multiplies Rare-or-higher encounter weights by 1.15.",
        stats: { HP: 60, DMG: 26, DEF: 22, SPD: 40, CRIT: 9 },
        bonus: { type: "rareEncounterWeightMultiplier", multiplier: 1.15 },
        rarity: Rarity.Rare,
        chanceWeight: 80,
    }),
    frostlynx: defineCompanion({
        name: "Frostlynx",
        lore: "A quiet hunter whose icy focus sharpens practice.",
        abilityDescription: "Grants 10% more XP.",
        stats: { HP: 70, DMG: 38, DEF: 30, SPD: 42, CRIT: 11 },
        bonus: { type: "experienceMultiplier", multiplier: 1.10 },
        rarity: Rarity.Epic,
        chanceWeight: 75,
    }),
    gildrake: defineCompanion({
        name: "Gildrake",
        lore: "A small dragon that carries a surprising hoard.",
        abilityDescription: "Adds $40 to money rewards.",
        stats: { HP: 92, DMG: 52, DEF: 45, SPD: 36, CRIT: 11 },
        bonus: { type: "balanceFlat", amount: 40 },
        rarity: Rarity.Legendary,
        chanceWeight: 70,
    }),
    dreamwhale: defineCompanion({
        name: "Dreamwhale",
        lore: "A gentle sky swimmer that remembers every lesson.",
        abilityDescription: "Adds 20 XP to rewards.",
        stats: { HP: 110, DMG: 40, DEF: 58, SPD: 28, CRIT: 7 },
        bonus: { type: "experienceFlat", amount: 20 },
        rarity: Rarity.Mythic,
        chanceWeight: 50,
    }),
    chronowing: defineCompanion({
        name: "Chronowing",
        lore: "An ancient traveler that guides its trainer along hidden paths.",
        abilityDescription: "Grants one extra skill point per level.",
        stats: { HP: 105, DMG: 60, DEF: 48, SPD: 70, CRIT: 17 },
        bonus: { type: "skillPointsFlat", amount: 1 },
        rarity: Rarity.Eternal,
        chanceWeight: 80,
    }),
};

for (const [key, companion] of Object.entries(createAdditionalCompanions())) {
    if (Object.hasOwn(catalog, key)) throw new Error(`Duplicate companion key: ${key}`);
    catalog[key] = companion;
}

export const companions: Readonly<Record<string, Companion>> = catalog;

export function replaceCompanion(key: string, definition: CompanionDefinition): void {
    if (!Object.hasOwn(catalog, key)) throw new Error(`Unknown companion: ${key}`);
    catalog[key] = defineCompanion(definition);
}

export const companionVariants = {
    silver: { name: "Silver", multiplier: 1.1, denominator: 1_000 },
    gold: { name: "Gold", multiplier: 1.25, denominator: 5_000 },
    shimmering: { name: "Shimmering", multiplier: 1.5, denominator: 25_000 },
    rainbow: { name: "Rainbow", multiplier: 2, denominator: 50_000 },
} as const;
export type CompanionVariant = keyof typeof companionVariants;

function isCompanionVariant(value: string): value is CompanionVariant {
    return Object.hasOwn(companionVariants, value);
}

export function companionIdentity(key: string): { baseKey: string; variant: CompanionVariant | null } | null {
    const [baseKey, variant, ...extra] = key.split("~");
    if (extra.length || !Object.hasOwn(companions, baseKey)) return null;
    if (variant === undefined) return { baseKey, variant: null };
    if (!isCompanionVariant(variant)) return null;
    return { baseKey, variant };
}

export function rollCompanionVariant(key: string, random: () => number = Math.random): string {
    if (!Object.hasOwn(companions, key)) throw new Error(`Unknown companion: ${key}`);
    const roll = random();
    if (!Number.isFinite(roll) || roll < 0 || roll >= 1) throw new Error("Invalid companion variant roll");
    let boundary = 0;
    for (const variant of ["rainbow", "shimmering", "gold", "silver"] as const) {
        boundary += 1 / companionVariants[variant].denominator;
        if (roll < boundary) return `${key}~${variant}`;
    }
    return key;
}

function scaledBonus(bonus: CompanionBonus, multiplier: number): CompanionBonus {
    if ("multiplier" in bonus) {
        return { ...bonus, multiplier: Number((1 + (bonus.multiplier - 1) * multiplier).toPrecision(12)) };
    }
    return { ...bonus, amount: Number((bonus.amount * multiplier).toPrecision(12)) };
}

function describeBonus(bonus: CompanionBonus): string {
    switch (bonus.type) {
        case "experienceMultiplier": return `${Number(((bonus.multiplier - 1) * 100).toPrecision(8))}% more XP`;
        case "balanceMultiplier": return `${Number(((bonus.multiplier - 1) * 100).toPrecision(8))}% more money`;
        case "casinoPayoutMultiplier": return `${Number(((bonus.multiplier - 1) * 100).toPrecision(8))}% more casino payouts`;
        case "rareEncounterWeightMultiplier": return `${bonus.multiplier}× Rare-or-higher encounter weights`;
        case "experienceFlat": return `+${bonus.amount} XP`;
        case "balanceFlat": return `+$${bonus.amount}`;
        case "skillPointsFlat": return `+${bonus.amount} skill points per level`;
    }
}

export function getCompanion(key: string): Companion | undefined {
    const identity = companionIdentity(key);
    if (!identity) return undefined;
    const base = companions[identity.baseKey];
    if (!identity.variant) return base;
    const variant = companionVariants[identity.variant];
    const bonus = scaledBonus(base.bonus, variant.multiplier);
    const stat = (value: number) => Math.round(value * variant.multiplier);
    return {
        ...base,
        name: `${variant.name} ${base.name}`,
        lore: base.lore,
        abilityDescription: `${describeBonus(bonus)}.`,
        description: `Base: ${base.description} ${variant.name} bonus: ${describeBonus(bonus)}.`,
        stats: {
            HP: stat(base.stats.HP),
            DMG: stat(base.stats.DMG),
            DEF: stat(base.stats.DEF),
            SPD: stat(base.stats.SPD),
            CRIT: stat(base.stats.CRIT),
        },
        bonus,
    };
}

export type CompanionReward = "experience" | "balance" | "casino" | "skillPoints";

export function applyCompanionBonus(amount: number, reward: CompanionReward, active?: Companion): number {
    const bonus = active?.bonus;
    if (!bonus) return amount;
    switch (bonus.type) {
        case "experienceMultiplier":
            return reward === "experience" ? amount * bonus.multiplier : amount;
        case "balanceMultiplier":
            return reward === "balance" ? amount * bonus.multiplier : amount;
        case "casinoPayoutMultiplier":
            return reward === "casino" ? amount * bonus.multiplier : amount;
        case "experienceFlat":
            return reward === "experience" ? amount + bonus.amount : amount;
        case "balanceFlat":
            return reward === "balance" ? amount + bonus.amount : amount;
        case "skillPointsFlat":
            return reward === "skillPoints" ? amount + bonus.amount : amount;
        case "rareEncounterWeightMultiplier":
            return amount;
    }
}

export function applyCompanionBonuses(amount: number, reward: CompanionReward, active: readonly Companion[]): number {
    const flat = active.filter(companion => !("multiplier" in companion.bonus));
    const multipliers = active.filter(companion => "multiplier" in companion.bonus);
    return [...flat, ...multipliers].reduce((value, companion) => applyCompanionBonus(value, reward, companion), amount);
}

export function companionCirculationDivisor(quantity: number): number {
    return 1 + quantity / 25;
}

export function companionSelectionWeights(
    circulation: readonly { key: string; quantity: string }[],
    active?: Companion | readonly Companion[],
    rareMultiplier = 1,
): { key: string; weight: number }[] {
    const counts = new Map(circulation.map(({ key, quantity }) => [key, Number(quantity)]));
    const activeCompanions: readonly Companion[] = active === undefined ? [] : "bonus" in active ? [active] : active;
    const entries = Object.entries(companions);
    const boost = activeCompanions.reduce((multiplier, equipped) =>
        multiplier * (equipped.bonus.type === "rareEncounterWeightMultiplier" ? equipped.bonus.multiplier : 1), rareMultiplier);
    const multipliers = Object.fromEntries(Object.values(Rarity).map(rarity =>
        [rarity, [Rarity.Common, Rarity.Uncommon].includes(rarity) ? 1 : boost]));
    const weights = raritySelectionWeights(entries.map(([key, companion]) => ({
        rarity: companion.rarity,
        weight: companion.chanceWeight / companionCirculationDivisor(counts.get(key) ?? 0),
    })), multipliers);
    return entries.map(([key], index) => ({ key, weight: weights[index] }));
}
