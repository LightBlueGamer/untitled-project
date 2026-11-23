export enum Rarity {
    Common = "Common",
    Uncommon = "Uncommon",
    Rare = "Rare",
    Epic = "Epic",
    Legendary = "Legendary",
    Mythic = "Mythic",
    Eternal = "Eternal"
}

export const rarityWeights: Readonly<Record<Rarity, number>> = {
    [Rarity.Common]: 65.47,
    [Rarity.Uncommon]: 22,
    [Rarity.Rare]: 7,
    [Rarity.Epic]: 3,
    [Rarity.Legendary]: 1.5,
    [Rarity.Mythic]: 0.8,
    [Rarity.Eternal]: 0.23,
};

export function raritySelectionWeights(
    entries: readonly { rarity: Rarity; weight: number }[],
    rarityMultipliers: Readonly<Partial<Record<Rarity, number>>> = {},
): number[] {
    const totals = new Map<Rarity, number>();
    for (const { rarity, weight } of entries) {
        if (!Number.isFinite(weight) || weight < 0) throw new Error("Invalid individual selection weight");
        totals.set(rarity, (totals.get(rarity) ?? 0) + weight);
    }
    return entries.map(({ rarity, weight }) => {
        const total = totals.get(rarity) ?? 0;
        const multiplier = rarityMultipliers[rarity] ?? 1;
        if (!Number.isFinite(multiplier) || multiplier < 0) throw new Error("Invalid rarity multiplier");
        return total > 0 ? rarityWeights[rarity] * multiplier * weight / total : 0;
    });
}