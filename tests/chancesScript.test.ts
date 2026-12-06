import { execFileSync } from "node:child_process";
import { describe, expect, test, vi } from "vitest";
import { companionSelectionWeights, companions } from "../src/resources/companions.js";
import { items } from "../src/resources/items.js";

vi.mock("../src/core/database.js", () => ({ getPool: vi.fn(), getCache: vi.fn() }));

import Player from "../src/classes/Player.js";
import { calculateScavengeWeights, scavengeOdds } from "../src/game/items/itemStorage.js";

describe("chance list script", () => {
    test("prints all baseline encounter and scavenge odds without database configuration", () => {
        const env = { ...process.env };
        delete env.POSTGRES_URL;
        delete env.REDIS_URL;
        const output = execFileSync("npm", ["run", "--silent", "chances"], {
            encoding: "utf8", env, timeout: 60_000,
        });
        const [companionSection, itemSection] = output.split("\nItems:\n");
        const companionLines = companionSection.split("\nCompanions:\n")[1].trim().split("\n");
        const itemLines = itemSection.trim().split("\n");
        const format = (odds: number) => odds.toLocaleString("en-US", { maximumFractionDigits: 2 });

        const weights = companionSelectionWeights([]);
        const total = weights.reduce((sum, entry) => sum + entry.weight, 0);
        expect(companionLines).toHaveLength(Object.keys(companions).length);
        for (const { key, weight } of weights) {
            expect(companionLines).toContain(`${companions[key].name} (${companions[key].rarity}) - approximately 1 in ${format(total / weight)}`);
        }

        const candidates = Object.entries(items).filter(([, item]) => item.canScavenge).map(([key, item]) => ({ key, item }));
        const odds = scavengeOdds(calculateScavengeWeights(candidates, new Map(), [], new Player("Baseline", ""), []));
        expect(itemLines).toHaveLength(Object.keys(items).length);
        for (const [index, { item }] of candidates.entries()) {
            expect(itemLines).toContain(`${item.name} (${item.rarity}) - approximately 1 in ${format(odds[index]!)}`);
        }
        for (const item of Object.values(items).filter(item => !item.canScavenge)) {
            expect(itemLines).toContain(`${item.name} (${item.rarity}) - not scavengable`);
        }
    }, 70_000);
});
