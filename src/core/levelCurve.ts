export function globalLevelXp(level: number): number {
    if (level < 1) throw new Error("Level must be at least 1");
    const baseRequirement = Math.floor(25 + 15 * level + 50 * Math.pow(1.15, level - 1));
    return baseRequirement * Math.ceil(level / 10);
}
