import { companionIdentity, companions, type CompanionVariant } from "../../resources/companions.js";
import { Rarity } from "../../resources/rarities.js";

const rarityValues: Readonly<Record<Rarity, number>> = {
    [Rarity.Common]: 25,
    [Rarity.Uncommon]: 100,
    [Rarity.Rare]: 400,
    [Rarity.Epic]: 1_500,
    [Rarity.Legendary]: 5_000,
    [Rarity.Mythic]: 12_000,
    [Rarity.Eternal]: 60_000,
};

const variantMultipliers: Readonly<Record<CompanionVariant, number>> = { silver: 5, gold: 10, shimmering: 25, rainbow: 50 };

const lowestPotential = 5;
const highestPotential = 155;
const perfectPotentialMultiplier = 5;

export function companionWorth(key: string, totalPotential: number, quantity = 1): number {
    const identity = companionIdentity(key);
    if (!identity) return 0;
    const quality = (totalPotential - lowestPotential * quantity) / (highestPotential - lowestPotential);
    const variant = identity.variant ? variantMultipliers[identity.variant] : 1;
    return Math.round(rarityValues[companions[identity.baseKey].rarity] * variant
        * (quantity + (perfectPotentialMultiplier - 1) * quality));
}
