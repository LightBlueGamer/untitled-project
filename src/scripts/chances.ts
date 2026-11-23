import { companionSelectionWeights, companions } from "../resources/companions.js";
import { getScavengeWeight, items } from "../resources/items.js";
import { raritySelectionWeights } from "../resources/rarities.js";

function denominators(weights: readonly number[]): number[] {
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (!Number.isFinite(total) || total <= 0 || weights.some(weight => !Number.isFinite(weight) || weight <= 0)) {
        throw new Error("Invalid chance distribution");
    }
    return weights.map(weight => total / weight);
}

function formatOdds(denominator: number): string {
    return `approximately 1 in ${denominator.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

const companionWeights = companionSelectionWeights([]);
const companionOdds = denominators(companionWeights.map(entry => entry.weight));
const itemEntries = Object.entries(items);
const scavengeEntries = itemEntries.filter(([, item]) => item.canScavenge);
const itemOdds = denominators(raritySelectionWeights(scavengeEntries.map(([, item]) => ({
    rarity: item.rarity, weight: getScavengeWeight(item),
}))));
const oddsByItem = new Map(scavengeEntries.map(([key], index) => [key, itemOdds[index]]));

console.log("Baseline chances: zero circulation, no tools, skills, auras, prestige or consumable bonuses.");
console.log("Companion chances are per wild encounter (species including all variants), not per message.");
console.log("Item chances are per scavenge item roll, not lootbox rewards.");
console.log("\nCompanions:");
for (const [index, { key }] of companionWeights.entries()) {
    console.log(`${companions[key].name} (${companions[key].rarity}) - ${formatOdds(companionOdds[index])}`);
}
console.log("\nItems:");
for (const [key, item] of itemEntries) {
    const odds = oddsByItem.get(key);
    console.log(`${item.name} (${item.rarity}) - ${odds === undefined ? "not scavengable" : formatOdds(odds)}`);
}
