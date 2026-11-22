import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { afterEach, describe, expect, test, vi } from "vitest";

type Action = { seq: number; move: string; allIn: boolean };
const action = (seq: number, move: string, allIn = false): Action => ({ seq, move, allIn });
const lobby = (handNo: number, actionSounds: Action[], id = "table") => ({ id, poker: { handNo, actionSounds } });

function setup() {
    const source = readFileSync("public/scripts/lobbies.js", "utf8");
    const code = source.slice(source.indexOf("  function playNewPokerActions("), source.indexOf("  function show("));
    const sound = { chips: vi.fn(), knock: vi.fn(), fold: vi.fn() };
    const context = createContext({ sound, window: { setTimeout }, Date });
    runInContext(`
        let heardPokerActions = null, pokerSoundUntil = 0, current = null, visible = true;
        const isPanelVisible = () => visible;
        ${code}
        this.show = (lobby, fresh = false) => { current = lobby; return playNewPokerActions(lobby, fresh); };
        this.setVisible = value => { visible = value; };
    `, context);
    return { context, sound };
}

afterEach(() => vi.useRealTimers());

describe("poker lobby sounds", () => {
    test("plays new actions once, including checks, folds and all-ins, without replaying on reconnect", () => {
        vi.useFakeTimers();
        const { context, sound } = setup();
        const old = [action(1, "blind")];
        context.show(lobby(1, old));
        vi.runAllTimers();
        expect(sound.chips).not.toHaveBeenCalled();
        const updated = [
            ...old, action(2, "check"), action(3, "call"), action(4, "raise"),
            action(5, "raise", true), action(6, "fold"),
        ];
        context.show(lobby(1, updated));
        context.show(lobby(1, updated));
        vi.runAllTimers();
        expect(sound.knock).toHaveBeenCalledTimes(1);
        expect(sound.chips.mock.calls).toEqual([[3], [6], [9]]);
        expect(sound.fold).toHaveBeenCalledTimes(1);
        context.show(lobby(1, old));
        context.show(lobby(1, updated));
        vi.runAllTimers();
        expect(sound.fold).toHaveBeenCalledTimes(1);
    });

    test("plays fresh blinds and new hands but does not replay hidden or old-table events", () => {
        vi.useFakeTimers();
        const { context, sound } = setup();
        context.show(lobby(1, [action(1, "blind"), action(2, "blind")]), true);
        vi.runAllTimers();
        expect(sound.chips.mock.calls).toEqual([[3], [3]]);
        context.setVisible(false);
        context.show(lobby(1, [action(1, "blind"), action(2, "blind"), action(3, "raise")]));
        context.setVisible(true);
        context.show(lobby(1, [action(1, "blind"), action(2, "blind"), action(3, "raise")]));
        vi.runAllTimers();
        expect(sound.chips).toHaveBeenCalledTimes(2);
        context.show(lobby(2, [action(1, "blind")]));
        vi.runAllTimers();
        expect(sound.chips).toHaveBeenCalledTimes(3);
        context.show(lobby(1, [action(1, "fold")], "other"));
        vi.runAllTimers();
        expect(sound.fold).not.toHaveBeenCalled();
    });
});
