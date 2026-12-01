import { companionVariants, companions, getCompanion } from "../resources/companions.js";
import { items } from "../resources/items.js";

export interface CompendiumEntry {
    kind: "companion" | "item";
    key: string;
    name: string;
}

const entries: CompendiumEntry[] = [
    ...Object.entries(companions).map(([key, companion]) => ({ kind: "companion" as const, key, name: companion.name })),
    ...Object.entries(items).map(([key, item]) => ({ kind: "item" as const, key, name: item.name })),
    ...Object.keys(companions).flatMap(key => Object.keys(companionVariants).map(variant => {
        const variantKey = `${key}~${variant}`;
        return { kind: "companion" as const, key: variantKey, name: getCompanion(variantKey)!.name };
    })),
];

export function searchCompendium(query: string): CompendiumEntry[] {
    const search = query.trim().toLowerCase();
    return entries.filter(entry => {
        if (!search && entry.key.includes("~")) return false;
        return entry.name.toLowerCase().includes(search) || entry.key.toLowerCase().includes(search);
    }).sort((a, b) => {
        const rank = (entry: CompendiumEntry) => {
            const name = entry.name.toLowerCase();
            const key = entry.key.toLowerCase();
            return name === search || key === search ? 0 : name.startsWith(search) || key.startsWith(search) ? 1 : 2;
        };
        return rank(a) - rank(b) || a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind);
    });
}

export function compendiumChoice(entry: CompendiumEntry) {
    return {
        name: `${entry.name} · ${entry.kind === "companion" ? "Companion" : "Item"}`.slice(0, 100),
        value: `${entry.kind}:${entry.key}`,
    };
}

export function selectedCompendiumEntry(value: string): CompendiumEntry | undefined {
    return entries.find(entry => `${entry.kind}:${entry.key}` === value);
}
