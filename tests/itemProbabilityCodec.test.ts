import { describe, expect, test } from "vitest";
import { packProbabilities, sameProbabilities, unpackProbabilities } from "../src/game/items/itemProbabilityCodec.js";

describe("item probability packing", () => {
    test("returns every value of a full hour exactly", () => {
        const rows = Array.from({ length: 60 }, (_, minute) => ({
            minute,
            probabilities: Object.fromEntries(Array.from({ length: 179 }, (_, item) => [`item_${item}`, Math.random() * 10 ** -(item % 9)])),
        }));
        const unpacked = unpackProbabilities(packProbabilities(rows));
        expect(unpacked).toEqual(rows);
        expect(sameProbabilities(unpacked, rows)).toBe(true);
    });

    test("keeps missing minutes, changing item lists and extreme values", () => {
        const rows = [
            { minute: 0, probabilities: { iron: 0, wood: -0, tiny: 5e-324 } },
            { minute: 7, probabilities: { iron: 1, new_item: Number.MAX_VALUE } },
            { minute: 8, probabilities: {} },
            { minute: 59, probabilities: { iron: 0.1 + 0.2, wood: -Number.MAX_VALUE, tiny: 1 / 3 } },
        ];
        const unpacked = unpackProbabilities(packProbabilities(rows));
        expect(sameProbabilities(unpacked, rows)).toBe(true);
        expect(Object.keys(unpacked[2].probabilities)).toEqual([]);
        expect(Object.is(unpacked[0].probabilities.wood, -0)).toBe(true);
        expect(unpackProbabilities(packProbabilities([rows[2]]))).toEqual([rows[2]]);
    });

    test("can return a single item", () => {
        const rows = [{ minute: 3, probabilities: { iron: 0.1, wood: 0.2 } }, { minute: 4, probabilities: { iron: 0.3 } }];
        const data = packProbabilities(rows);
        expect(unpackProbabilities(data, "wood")).toEqual([{ minute: 3, probabilities: { wood: 0.2 } }, { minute: 4, probabilities: {} }]);
        expect(unpackProbabilities(data, "iron").map(row => row.probabilities.iron)).toEqual([0.1, 0.3]);
        expect(unpackProbabilities(data, "unknown").map(row => row.probabilities)).toEqual([{}, {}]);
    });

    test("notices any difference", () => {
        const rows = [{ minute: 1, probabilities: { iron: 0.3, wood: 0 } }];
        expect(sameProbabilities(rows, [{ minute: 1, probabilities: { iron: 0.1 + 0.2, wood: 0 } }])).toBe(false);
        expect(sameProbabilities(rows, [{ minute: 1, probabilities: { iron: 0.3 } }])).toBe(false);
        expect(sameProbabilities(rows, [{ minute: 2, probabilities: { iron: 0.3, wood: 0 } }])).toBe(false);
        expect(sameProbabilities(rows, [])).toBe(false);
    });

    test("refuses rows it could not return exactly", () => {
        expect(() => packProbabilities([])).toThrow();
        expect(() => packProbabilities([{ minute: 60, probabilities: {} }])).toThrow();
        expect(() => packProbabilities([{ minute: 2, probabilities: {} }, { minute: 2, probabilities: {} }])).toThrow();
        expect(() => packProbabilities([{ minute: 2, probabilities: { iron: NaN } }])).toThrow();
        expect(() => packProbabilities([{ minute: 2, probabilities: { iron: null as unknown as number } }])).toThrow();
        expect(() => unpackProbabilities(Buffer.from([9, 1, 2]))).toThrow();
    });
});
