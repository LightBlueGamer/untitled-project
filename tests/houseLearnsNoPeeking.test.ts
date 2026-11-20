import { describe, expect, test, vi } from "vitest";

const rng = vi.hoisted(() => ({ seed: 1 }));
vi.mock("node:crypto", async importOriginal => {
    const crypto = await importOriginal<typeof import("node:crypto")>();
    return {
        ...crypto,
        randomInt: (max: number) => {
            rng.seed = (rng.seed * 1664525 + 1013904223) >>> 0;
            return rng.seed % max;
        },
    };
});

import { emptyProfile, newHouseGame, playBot } from "../src/houseLearnsGame.js";

describe("Prestigious hidden-card isolation", () => {
    test("takes the same active-hand action with the same randomness despite different player cards", () => {
        const first = newHouseGame(100, emptyProfile(), emptyProfile());
        first.stage = "preflop";
        first.turn = 1;
        first.seats[0].acted = false;
        first.seats[0].hole = [{ rank: "2", suit: "♠" }, { rank: "3", suit: "♥" }];
        const second = structuredClone(first);
        second.seats[0].hole = [{ rank: "A", suit: "♠" }, { rank: "A", suit: "♥" }];
        const player = emptyProfile();
        const global = emptyProfile();
        rng.seed = 123;
        playBot(first, player, global);
        rng.seed = 123;
        playBot(second, player, global);
        expect(first.stage).toBe(second.stage);
        expect(first.message).toBe(second.message);
        expect(first.seats[1]).toEqual(second.seats[1]);
        expect(player).toEqual(emptyProfile());
        expect(global).toEqual(emptyProfile());
    });
});
