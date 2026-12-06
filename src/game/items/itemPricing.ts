import { items } from "../../resources/items.js";
import { Rarity } from "../../resources/rarities.js";

export function itemPrices(circulation: ReadonlyMap<string, string>): Map<string, number> {
    const totals = new Map(Object.values(Rarity).map(rarity => [rarity, 0]));
    for (const [key, quantity] of circulation) {
        const item = Object.hasOwn(items, key) ? items[key] : undefined;
        if (!item) continue;
        const count = Number(quantity);
        if (!Number.isFinite(count) || count < 0) throw new Error(`Invalid circulation for ${key}`);
        totals.set(item.rarity, totals.get(item.rarity)! + count);
    }
    const total = [...totals.values()].reduce((sum, count) => sum + count, 0);
    return new Map(Object.entries(items).map(([key, item]) => {
        if (item.price <= 0) return [key, 0];
        const own = Number(circulation.get(key) ?? 0);
        const sameRarity = Math.max(0, totals.get(item.rarity)! - own);
        const otherRarities = Math.max(0, total - totals.get(item.rarity)!);
        const scarcity = 0.1 * Math.log((Math.max(1, sameRarity) + 1) / (Math.max(1, own) + 1)) / Math.log(11 / 2);
        const widerSupply = Math.log10(otherRarities + 1);
        const widerMarket = 0.05 * widerSupply / (5 + widerSupply);
        const price = Math.max(1, Math.round(item.price * (1 + scarcity + widerMarket)));
        if (!Number.isSafeInteger(price)) throw new Error(`Invalid calculated price for ${key}`);
        return [key, price];
    }));
}
