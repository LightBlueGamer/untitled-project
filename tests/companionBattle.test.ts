import { describe, expect, test } from "vitest";
import {
    BATTLE_RULES, BattleError, companionBattleView, companionDuelView, newCompanionBattle,
    newCompanionDuel, playCompanionDuelRound, playCompanionRound, validateCompanionAction,
} from "../src/game/companions/companionBattle.js";
import { companions, getCompanion } from "../src/resources/companions.js";
import { companionSpecials } from "../src/resources/companionSpecials.js";

const noCrit = (max: number) => max - 1;

describe("companion practice battles", () => {
    test("individual names, IDs and Potential are snapshotted into both battle modes", () => {
        const copy = { id: "123", key: "mossprout~gold", gender: "M" as const,
            nickname: "Sprout", potential: { HP: 31, DMG: 11, DEF: 1, SPD: 1, CRIT: 1 } };
        const practice = newCompanionBattle([copy], () => 0);
        const duel = newCompanionDuel([copy], [{ ...copy, id: "456", nickname: "Opponent" }]);
        for (const member of [practice.player.team[0], duel.player.team[0], duel.bot.team[0]]) {
            expect(member).toMatchObject({ stats: { HP: 73, DMG: 17 }, hp: 73, maxHp: 73 });
        }
        expect(practice.player.team[0]).toMatchObject({ instanceId: "123", name: "Sprout" });
        expect(duel.bot.team[0]).toMatchObject({ instanceId: "456", name: "Opponent" });
        copy.nickname = "Changed";
        copy.potential.HP = 1;
        expect(practice.player.team[0]).toMatchObject({ name: "Sprout", maxHp: 73 });
    });

    test("resolves both players' actual teams while keeping unseen companions hidden for each side", () => {
        const battle = newCompanionDuel(["mossprout", "coinling"], ["sparkit", "pebblepup"]);
        const firstView = companionDuelView(battle, "player", { id: "two", name: "Two" });
        const secondView = companionDuelView(battle, "bot", { id: "one", name: "One" });
        expect(firstView.player.team.map(member => member.key)).toEqual(["mossprout", "coinling"]);
        expect(secondView.player.team.map(member => member.key)).toEqual(["sparkit", "pebblepup"]);
        expect(firstView.bot.team[1]).toBeNull();
        expect(secondView.bot.team[1]).toBeNull();
        expect(firstView).not.toHaveProperty("botAction");
        expect(() => validateCompanionAction(battle, "bot", { move: "switch", slot: 2 })).toThrow("bench");
        playCompanionDuelRound(battle, { move: "switch", slot: 1 }, { move: "rest" }, noCrit);
        expect(battle.botAction).toBeNull();
        expect(companionDuelView(battle, "bot", { id: "one", name: "One" }).bot.team[1]?.key).toBe("coinling");
        const mirrored = companionDuelView(battle, "bot", { id: "one", name: "One" });
        expect(mirrored.events?.[0].side).toBe("bot");
        expect(mirrored.events?.[0].bot.slot).toBe(1);
        expect(mirrored.events?.[0].player.slot).toBe(0);
    });

    test("provides an individually authored special with distinct mechanics for every species", () => {
        expect(Object.keys(companionSpecials).sort()).toEqual(Object.keys(companions).sort());
        const specials = Object.values(companionSpecials);
        expect(new Set(specials.map(item => item[0])).size).toBe(specials.length);
        expect(new Set(specials.map(item => JSON.stringify(item.slice(1)))).size).toBe(specials.length);
    });

    test("snapshots variants and duplicates, matches the team size, and hides the bot's choice", () => {
        const battle = newCompanionBattle(["mossprout", "mossprout~gold", "mossprout"], () => 0);
        expect(battle.player.team).toHaveLength(3);
        expect(battle.bot.team).toHaveLength(3);
        expect(battle.player.team[1].stats).toEqual(getCompanion("mossprout~gold")!.stats);
        expect(battle.player.team[1].stats).toEqual({ HP: 56, DMG: 15, DEF: 23, SPD: 20, CRIT: 4 });
        expect(battle.player.team[1].special).toEqual(battle.player.team[0].special);
        battle.player.team[0].hp--;
        expect(battle.player.team[2].hp).toBe(battle.player.team[2].maxHp);
        expect(companionBattleView(battle)).not.toHaveProperty("botAction");
        expect(battle.botAction).not.toBeNull();
        expect(() => newCompanionBattle([])).toThrow(BattleError);
        expect(() => newCompanionBattle(["retired"])).toThrow("cannot battle");
    });

    test("rolls a variant independently after choosing a matched species", () => {
        const make = (variantRoll: number) => newCompanionBattle(["mossprout"], max =>
            max === 50_000 ? variantRoll : 0).bot.team[0].key;
        const rainbow = make(0);
        const shimmering = make(1);
        const gold = make(3);
        const silver = make(13);
        const normal = make(63);
        expect(rainbow).toBe(`${normal}~rainbow`);
        expect(shimmering).toBe(`${normal}~shimmering`);
        expect(gold).toBe(`${normal}~gold`);
        expect(silver).toBe(`${normal}~silver`);
    });

    test("hides unused opponents until they enter, including switches and automatic replacements", () => {
        const battle = newCompanionBattle(["mossprout", "coinling", "sparkit"], () => 0);
        let view = companionBattleView(battle);
        expect(view.bot.team[0]?.name).toBe(battle.bot.team[0].name);
        expect(view.bot.team.slice(1)).toEqual([null, null]);
        battle.botAction = { move: "switch", slot: 1 };
        battle.player.team[0].stats = { ...battle.player.team[0].stats, DMG: 10000 };
        playCompanionRound(battle, { move: "attack" }, noCrit);
        expect(battle.bot.active).toBe(0);
        view = companionBattleView(battle);
        expect(view.bot.team[1]?.name).toBe(battle.bot.team[1].name);
        expect(view.bot.team[1]?.hp).toBe(0);
        expect(view.bot.team[2]).toBeNull();
        expect(battle.events?.map(event => [event.side, event.kind])).toEqual([
            ["bot", "switch"], ["player", "attack"], ["bot", "replacement"],
        ]);
        expect(battle.events?.flatMap(event => event.messages)).toEqual(battle.log);
        expect(battle.events?.map(event => event.bot.slot)).toEqual([1, 1, 0]);
        expect(battle.events?.[0].bot.hp).toBeGreaterThan(0);
        expect(battle.events?.[1].bot.hp).toBe(0);
        expect(Object.keys(battle.events![0].bot).sort()).toEqual(["hp", "maxHp", "name", "slot", "stamina"]);
        battle.bot.team[0].hp = 1;
        battle.botAction = { move: "defend" };
        playCompanionRound(battle, { move: "attack" }, noCrit);
        expect(battle.bot.active).toBe(2);
        expect(companionBattleView(battle).bot.team.every(Boolean)).toBe(true);
    });

    test("handles saved battles from before revealed slots were tracked", () => {
        const battle = newCompanionBattle(["mossprout", "coinling"], () => 0);
        delete battle.revealedBotSlots;
        delete battle.revealedPlayerSlots;
        expect(companionBattleView(battle).bot.team[1]).toBeNull();
        battle.botAction = { move: "switch", slot: 1 };
        playCompanionRound(battle, { move: "defend" }, noCrit);
        expect(companionBattleView(battle).bot.team.every(Boolean)).toBe(true);
        expect(battle.revealedPlayerSlots).toEqual([0]);
    });

    test("keeps previously active practice companions revealed for spectators", () => {
        const battle = newCompanionBattle(["mossprout", "coinling"], () => 0);
        battle.botAction = { move: "defend" };
        playCompanionRound(battle, { move: "switch", slot: 1 }, noCrit);
        battle.botAction = { move: "defend" };
        playCompanionRound(battle, { move: "switch", slot: 0 }, noCrit);
        expect(battle.revealedPlayerSlots).toEqual([0, 1]);
        expect(companionBattleView(battle)).not.toHaveProperty("revealedPlayerSlots");
    });

    test("defending reduces damage and resting restores only the active companion's stamina", () => {
        const battle = newCompanionBattle(["mossprout", "coinling"], () => 0);
        battle.botAction = { move: "attack" };
        battle.player.team[0].stamina = 10;
        const defending = structuredClone(battle);
        playCompanionRound(battle, { move: "rest" }, noCrit);
        playCompanionRound(defending, { move: "defend" }, noCrit);
        const damage = battle.player.team[0].maxHp - battle.player.team[0].hp;
        const defendedDamage = defending.player.team[0].maxHp - defending.player.team[0].hp;
        expect(defendedDamage).toBeLessThan(damage);
        expect(battle.player.team[0].stamina).toBe(10 + BATTLE_RULES.restGain);
        expect(battle.player.team[1].stamina).toBe(BATTLE_RULES.maxStamina);
    });

    test("switching resolves before attacks and invalid switches or unaffordable moves do not advance", () => {
        const battle = newCompanionBattle(["mossprout", "coinling"], () => 0);
        battle.botAction = { move: "attack" };
        const before = structuredClone(battle);
        expect(() => playCompanionRound(battle, { move: "switch", slot: 0 }, noCrit)).toThrow("bench");
        expect(battle).toEqual(before);
        battle.player.team[0].stamina = 0;
        expect(() => playCompanionRound(battle, { move: "attack" }, noCrit)).toThrow("stamina");
        playCompanionRound(battle, { move: "switch", slot: 1 }, noCrit);
        expect(battle.player.active).toBe(1);
        expect(battle.player.team[0].hp).toBe(battle.player.team[0].maxHp);
        expect(battle.player.team[1].hp).toBeLessThan(battle.player.team[1].maxHp);
    });

    test.each([
        { playerMove: "special", botMove: "attack", playerSpeed: 100, botSpeed: 100, haste: 0, tie: 0, first: "bot" },
        { playerMove: "special", botMove: "attack", playerSpeed: 140, botSpeed: 100, haste: 0, tie: 0, first: "player" },
        { playerMove: "attack", botMove: "special", playerSpeed: 100, botSpeed: 110, haste: 0, tie: 0, first: "player" },
        { playerMove: "special", botMove: "attack", playerSpeed: 100, botSpeed: 75, haste: 0, tie: 0, first: "player" },
        { playerMove: "special", botMove: "attack", playerSpeed: 100, botSpeed: 75, haste: 0, tie: 1, first: "bot" },
        { playerMove: "special", botMove: "attack", playerSpeed: 100, botSpeed: 100, haste: 40, tie: 0, first: "player" },
        { playerMove: "special", botMove: "special", playerSpeed: 100, botSpeed: 80, haste: 0, tie: 0, first: "player" },
        { playerMove: "special", botMove: "defend", playerSpeed: 999, botSpeed: 1, haste: 0, tie: 0, first: "bot" },
    ] as const)("orders $playerMove versus $botMove using effective speed", ({ playerMove, botMove, playerSpeed, botSpeed, haste, tie, first }) => {
        const battle = newCompanionBattle(["mossprout"], () => 0);
        const player = battle.player.team[0];
        const bot = battle.bot.team[0];
        player.stats = { ...player.stats, SPD: playerSpeed };
        bot.stats = { ...bot.stats, SPD: botSpeed };
        player.hp = player.maxHp = bot.hp = bot.maxHp = 10000;
        player.haste = haste;
        battle.botAction = { move: botMove };
        playCompanionRound(battle, { move: playerMove }, max => max === 2 ? tie : max - 1);
        expect(battle.events?.[0].side).toBe(first);
        expect(player.haste).toBe(0);
    });

    test("resolves specials, including healing and draining stamina before the opposing move", () => {
        const healing = newCompanionBattle(["mossprout"], () => 0);
        healing.player.team[0].hp = 20;
        healing.botAction = { move: "defend" };
        playCompanionRound(healing, { move: "special" }, noCrit);
        expect(healing.player.team[0].hp).toBe(25);
        expect(healing.player.team[0].stamina).toBe(70);
        expect(healing.log.some(line => line.includes("Root Renewal"))).toBe(true);

        const draining = newCompanionBattle(["bramblet"], () => 0);
        draining.player.team[0].stats = { ...draining.player.team[0].stats, SPD: 999 };
        draining.bot.team[0].stamina = 30;
        draining.bot.team[0].hp = draining.bot.team[0].maxHp = 10000;
        draining.botAction = { move: "special" };
        playCompanionRound(draining, { move: "special" }, noCrit);
        expect(draining.bot.team[0].stamina).toBe(16);
        expect(draining.log.some(line => line.includes("lacked stamina"))).toBe(true);
        expect(draining.events?.map(event => [event.side, event.kind])).toEqual([["player", "special"], ["bot", "failed"]]);
    });

    test("poison affects the bench and the round limit resolves a draw", () => {
        const battle = newCompanionBattle(["mossprout", "coinling"], () => 0);
        const benched = battle.player.team[0];
        benched.poison = { amount: 5, turns: 2 };
        battle.botAction = { move: "defend" };
        playCompanionRound(battle, { move: "switch", slot: 1 }, noCrit);
        expect(benched.hp).toBe(benched.maxHp - Math.round(benched.maxHp * 0.05));
        expect(benched.poison?.turns).toBe(1);
        expect(battle.events?.find(event => event.kind === "poison")?.side).toBeNull();
        const limit = newCompanionBattle(["mossprout"], () => 0);
        limit.round = BATTLE_RULES.roundLimit;
        limit.botAction = { move: "defend" };
        playCompanionRound(limit, { move: "defend" }, noCrit);
        expect(limit.result).toBe("draw");
        expect(limit.botAction).toBeNull();
        expect(() => playCompanionRound(limit, { move: "rest" })).toThrow("ended");
    });

    test("special shields absorb the next hit and poison expires after two ticks", () => {
        const shielding = newCompanionBattle(["pebblepup"], () => 0);
        shielding.player.team[0].stats = { ...shielding.player.team[0].stats, SPD: 999 };
        shielding.bot.team[0].hp = shielding.bot.team[0].maxHp = 10000;
        shielding.botAction = { move: "attack" };
        const unshielded = structuredClone(shielding);
        playCompanionRound(shielding, { move: "special" }, noCrit);
        playCompanionRound(unshielded, { move: "attack" }, noCrit);
        expect(shielding.player.team[0].hp).toBeGreaterThan(unshielded.player.team[0].hp);
        expect(shielding.player.team[0].shield).toBe(0);

        const poisoning = newCompanionBattle(["bramblebee"], () => 0);
        poisoning.bot.team[0].hp = poisoning.bot.team[0].maxHp = 10000;
        poisoning.botAction = { move: "defend" };
        playCompanionRound(poisoning, { move: "special" }, noCrit);
        expect(poisoning.bot.team[0].poison?.turns).toBe(1);
        poisoning.botAction = { move: "defend" };
        playCompanionRound(poisoning, { move: "rest" }, noCrit);
        expect(poisoning.bot.team[0].poison).toBeNull();
        expect(poisoning.log.some(line => line.includes("poison damage"))).toBe(true);
    });
});
