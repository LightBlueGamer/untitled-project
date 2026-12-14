import { randomInt } from "node:crypto";
import { companionIdentity, companionPotentialStats, companions, getCompanion, rollCompanionVariant, type CompanionGender, type CompanionStats } from "../../resources/companions.js";
import { companionSpecials, type CompanionSpecial } from "../../resources/companionSpecials.js";
import type { CompanionInstance } from "./companionInstances.js";
import { companionImageUrl, companionThumbnailUrl } from "../../resources/companionImages.js";

export const BATTLE_RULES = {
    maxStamina: 100, attackCost: 12, specialCost: 30, specialSpeedPercent: 75, restGain: 40, roundLimit: 50,
} as const;
const { maxStamina: MAX_STAMINA, attackCost: ATTACK_COST, specialCost: SPECIAL_COST,
    specialSpeedPercent: SPECIAL_SPEED_PERCENT, restGain: REST_GAIN, roundLimit: ROUND_LIMIT } = BATTLE_RULES;

export type BattleAction = { move: "attack" | "special" | "defend" | "rest" } | { move: "switch"; slot: number };
export interface Battler {
    key: string;
    instanceId?: string;
    gender?: CompanionGender;
    name: string;
    stats: CompanionStats;
    special: CompanionSpecial;
    hp: number;
    maxHp: number;
    stamina: number;
    shield: number;
    weaken: number;
    haste: number;
    poison: { amount: number; turns: number } | null;
}
interface BattleSide { team: Battler[]; active: number }
interface PlaybackStatus { slot: number; name: string; hp: number; maxHp: number; stamina: number }
export interface BattleEvent {
    side: "player" | "bot" | null;
    kind: BattleAction["move"] | "failed" | "poison" | "replacement" | "end";
    messages: string[];
    player: PlaybackStatus;
    bot: PlaybackStatus;
}
export interface CompanionBattle {
    version: 1;
    round: number;
    player: BattleSide;
    bot: BattleSide;
    botAction: BattleAction | null;
    result: "win" | "loss" | "draw" | "forfeit" | null;
    log: string[];
    events?: BattleEvent[];
    opponent?: { id: string | null; name: string };
    revealedBotSlots?: number[];
    revealedPlayerSlots?: number[];
}

export class BattleError extends Error {}

function battler(member: string | CompanionInstance): Battler {
    const key = typeof member === "string" ? member : member.key;
    const identity = companionIdentity(key);
    const companion = getCompanion(key);
    const special = identity && companionSpecials[identity.baseKey];
    if (!companion || !special) throw new BattleError(`Companion ${key} cannot battle.`);
    const stats = typeof member === "string" ? companion.stats : companionPotentialStats(companion.stats, member.potential);
    const maxHp = Math.max(1, Math.round(stats.HP));
    return {
        key, name: (typeof member === "string" ? null : member.nickname) ?? companion.name,
        ...(typeof member === "string" ? {} : { instanceId: member.id, gender: member.gender }),
        stats: { ...stats }, special: [...special],
        hp: maxHp, maxHp, stamina: MAX_STAMINA, shield: 0, weaken: 0, haste: 0, poison: null,
    };
}

function strength(stats: CompanionStats): number {
    return stats.HP + stats.DMG * 2 + stats.DEF * 0.6 + stats.SPD * 0.6 + stats.CRIT;
}

function matchedTeam(team: Battler[], roll: (max: number) => number): Battler[] {
    const candidates = Object.keys(companions).map(key => battler(key));
    return team.map(member => {
        const score = strength(member.stats);
        const closest = [...candidates].sort((a, b) =>
            Math.abs(Math.log(strength(a.stats) / score)) - Math.abs(Math.log(strength(b.stats) / score))).slice(0, 6);
        const key = closest[roll(closest.length)].key;
        return battler(rollCompanionVariant(key, () => (roll(50_000) + 0.5) / 50_000));
    });
}

function canSwitch(side: BattleSide, slot: number): boolean {
    return Number.isInteger(slot) && slot >= 0 && slot < side.team.length && slot !== side.active && side.team[slot].hp > 0;
}

function validateAction(side: BattleSide, action: BattleAction): void {
    const active = side.team[side.active];
    if (action.move === "switch") {
        if (!canSwitch(side, action.slot)) throw new BattleError("Choose a living companion on the bench.");
    } else if (action.move === "attack" && active.stamina < ATTACK_COST) {
        throw new BattleError("Not enough stamina to attack.");
    } else if (action.move === "special" && active.stamina < SPECIAL_COST) {
        throw new BattleError("Not enough stamina for the special move.");
    }
}

export function validateCompanionAction(battle: CompanionBattle, side: "player" | "bot", action: BattleAction): void {
    if (battle.result) throw new BattleError("This battle has ended.");
    validateAction(battle[side], action);
}

function botAction(battle: CompanionBattle, roll: (max: number) => number): BattleAction {
    const side = battle.bot;
    const active = side.team[side.active];
    const replacements = side.team.map((member, slot) => ({ member, slot }))
        .filter(({ member, slot }) => canSwitch(side, slot) && member.hp / member.maxHp > active.hp / active.maxHp + 0.35);
    if (replacements.length && active.hp / active.maxHp < 0.3 && roll(100) < 35) {
        return { move: "switch", slot: replacements[roll(replacements.length)].slot };
    }
    if (active.stamina < ATTACK_COST || (active.stamina < SPECIAL_COST && roll(100) < 45)) return { move: "rest" };
    const choice = roll(100);
    if (choice < 12) return { move: "defend" };
    if (active.stamina >= SPECIAL_COST && choice < 60) return { move: "special" };
    return { move: "attack" };
}

export function newCompanionBattle(keys: (string | CompanionInstance)[], roll: (max: number) => number = randomInt): CompanionBattle {
    if (keys.length < 1 || keys.length > 5) throw new BattleError("Add one to five companions to your team first.");
    const team = keys.map(battler);
    const battle: CompanionBattle = {
        version: 1, round: 1, player: { team, active: 0 },
        bot: { team: matchedTeam(team, roll), active: 0 }, botAction: null, result: null,
        log: ["The battle begins."], events: [], revealedBotSlots: [0], revealedPlayerSlots: [0],
    };
    battle.botAction = botAction(battle, roll);
    return battle;
}

export function newCompanionDuel(playerKeys: (string | CompanionInstance)[], opponentKeys: (string | CompanionInstance)[]): CompanionBattle {
    if (playerKeys.length < 1 || playerKeys.length > 5 || opponentKeys.length < 1 || opponentKeys.length > 5) {
        throw new BattleError("Both players need a team of one to five companions.");
    }
    return {
        version: 1, round: 1,
        player: { team: playerKeys.map(battler), active: 0 },
        bot: { team: opponentKeys.map(battler), active: 0 },
        botAction: null, result: null, log: ["The battle begins."], events: [],
        revealedBotSlots: [0], revealedPlayerSlots: [0],
    };
}

function applyHit(attacker: Battler, defender: Battler, special: boolean, guarding: boolean,
    roll: (max: number) => number, log: string[]): void {
    const [name, power, effect, amount] = attacker.special;
    const multiplier = special ? power : 100;
    const defense = defender.stats.DEF * (special && effect === "pierce" ? 1 - amount / 100 : 1);
    const critical = roll(100) < Math.min(100, Math.max(0, Math.round(attacker.stats.CRIT)));
    let damage = attacker.stats.DMG * multiplier / 100 * 100 / (100 + defense);
    if (critical) damage *= 1.5;
    damage *= 1 - attacker.weaken / 100;
    attacker.weaken = 0;
    if (guarding) damage *= 0.5;
    if (defender.shield) {
        damage *= 1 - defender.shield / 100;
        defender.shield = 0;
    }
    damage = Math.min(defender.hp, Math.max(1, Math.round(damage)));
    defender.hp -= damage;
    log.push(`${attacker.name} used ${special ? name : "Attack"} on ${defender.name} for ${damage} damage${critical ? " (critical)" : ""}.`);
    if (!special) return;
    if (effect === "heal") {
        const healed = Math.min(attacker.maxHp - attacker.hp, Math.round(attacker.maxHp * amount / 100));
        attacker.hp += healed;
        if (healed) log.push(`${attacker.name} recovered ${healed} HP.`);
    } else if (effect === "shield") {
        attacker.shield = Math.max(attacker.shield, amount);
        log.push(`${attacker.name} gained a ${amount}% shield against the next hit.`);
    } else if (effect === "sap") {
        const drained = Math.min(defender.stamina, amount);
        defender.stamina -= drained;
        log.push(`${defender.name} lost ${drained} stamina.`);
    } else if (effect === "energize") {
        const gained = Math.min(MAX_STAMINA - attacker.stamina, amount);
        attacker.stamina += gained;
        log.push(`${attacker.name} recovered ${gained} stamina.`);
    } else if (effect === "recoil") {
        const recoil = Math.min(attacker.hp, Math.max(1, Math.round(damage * amount / 100)));
        attacker.hp -= recoil;
        log.push(`${attacker.name} took ${recoil} recoil damage.`);
    } else if (effect === "poison" && defender.hp > 0) {
        defender.poison = { amount, turns: 2 };
        log.push(`${defender.name} was poisoned for two rounds.`);
    } else if (effect === "weaken" && defender.hp > 0) {
        defender.weaken = Math.max(defender.weaken, amount);
        log.push(`${defender.name}'s next attack is weakened by ${amount}%.`);
    } else if (effect === "haste") {
        attacker.haste = amount;
        log.push(`${attacker.name} gained ${amount}% speed next round.`);
    }
}

export function playCompanionRound(
    battle: CompanionBattle, action: BattleAction, roll: (max: number) => number = randomInt,
): void {
    if (battle.result || !battle.botAction) throw new BattleError("This battle has ended.");
    resolveRound(battle, action, battle.botAction, roll, true);
}

export function playCompanionDuelRound(
    battle: CompanionBattle, action: BattleAction, opponentAction: BattleAction, roll: (max: number) => number = randomInt,
): void {
    if (battle.result) throw new BattleError("This battle has ended.");
    validateAction(battle.bot, opponentAction);
    resolveRound(battle, action, opponentAction, roll, false);
}

function resolveRound(
    battle: CompanionBattle, action: BattleAction, opponentAction: BattleAction,
    roll: (max: number) => number, computerOpponent: boolean,
): void {
    validateAction(battle.player, action);
    battle.revealedBotSlots ??= [battle.bot.active];
    battle.revealedPlayerSlots ??= [battle.player.active];
    const log: string[] = [];
    const events: BattleEvent[] = [];
    const snapshot = (side: BattleSide): PlaybackStatus => {
        const member = side.team[side.active];
        return { slot: side.active, name: member.name, hp: member.hp, maxHp: member.maxHp, stamina: member.stamina };
    };
    const record = (side: BattleEvent["side"], kind: BattleEvent["kind"], start: number) => {
        events.push({ side, kind, messages: log.slice(start), player: snapshot(battle.player), bot: snapshot(battle.bot) });
    };
    const actions = [
        { side: battle.player, other: battle.bot, action, actor: battle.player.team[battle.player.active] },
        { side: battle.bot, other: battle.player, action: opponentAction, actor: battle.bot.team[battle.bot.active] },
    ];
    const priority = (move: BattleAction["move"]) => move === "switch" ? 2 : move === "defend" ? 1 : 0;
    const speeds = actions.map(entry => entry.actor.stats.SPD * (100 + entry.actor.haste) *
        (entry.action.move === "special" ? SPECIAL_SPEED_PERCENT : 100));
    for (const entry of actions) entry.actor.haste = 0;
    const difference = priority(actions[0].action.move) - priority(actions[1].action.move) || speeds[0] - speeds[1];
    if (difference < 0 || (difference === 0 && roll(2) === 1)) actions.reverse();
    const guarding = new Set<Battler>();
    for (const entry of actions) {
        const { side, other, actor } = entry;
        if (actor.hp <= 0) continue;
        const move = entry.action;
        const start = log.length;
        const actingSide = side === battle.player ? "player" : "bot";
        if (move.move === "switch") {
            side.active = move.slot;
            if (side === battle.bot && !battle.revealedBotSlots.includes(side.active)) battle.revealedBotSlots.push(side.active);
            if (side === battle.player && battle.revealedPlayerSlots && !battle.revealedPlayerSlots.includes(side.active)) {
                battle.revealedPlayerSlots.push(side.active);
            }
            log.push(`${actor.name} switched to slot ${side.active + 1}: ${side.team[side.active].name}.`);
        } else if (move.move === "defend") {
            guarding.add(actor);
            log.push(`${actor.name} defended.`);
        } else if (move.move === "rest") {
            const gained = Math.min(REST_GAIN, MAX_STAMINA - actor.stamina);
            actor.stamina += gained;
            log.push(`${actor.name} rested and recovered ${gained} stamina.`);
        } else {
            const defender = other.team[other.active];
            if (defender.hp <= 0) continue;
            // Stamina can have been drained by the first action after both moves were chosen.
            const cost = move.move === "special" ? SPECIAL_COST : ATTACK_COST;
            if (actor.stamina < cost) {
                log.push(`${actor.name} lacked stamina and could not act.`);
                record(actingSide, "failed", start);
                continue;
            }
            actor.stamina -= cost;
            applyHit(actor, defender, move.move === "special", guarding.has(defender), roll, log);
        }
        record(actingSide, move.move, start);
    }
    for (const side of [battle.player, battle.bot]) {
        for (const member of side.team) {
            if (member.hp > 0 && member.poison) {
                const start = log.length;
                const damage = Math.min(member.hp, Math.max(1, Math.round(member.maxHp * member.poison.amount / 100)));
                member.hp -= damage;
                log.push(`${member.name} took ${damage} poison damage.`);
                if (--member.poison.turns === 0) member.poison = null;
                record(member === side.team[side.active] ? (side === battle.player ? "player" : "bot") : null, "poison", start);
            }
        }
    }
    for (const side of [battle.player, battle.bot]) {
        if (side.team[side.active].hp === 0) {
            const next = side.team.findIndex(member => member.hp > 0);
            if (next >= 0) {
                const start = log.length;
                side.active = next;
                if (side === battle.bot && !battle.revealedBotSlots.includes(next)) battle.revealedBotSlots.push(next);
                if (side === battle.player && battle.revealedPlayerSlots && !battle.revealedPlayerSlots.includes(next)) {
                    battle.revealedPlayerSlots.push(next);
                }
                log.push(`Slot ${next + 1}: ${side.team[next].name} entered the battle.`);
                record(side === battle.player ? "player" : "bot", "replacement", start);
            }
        }
    }
    const alive = (side: BattleSide) => side.team.some(member => member.hp > 0);
    if (!alive(battle.player) || !alive(battle.bot)) {
        battle.result = alive(battle.player) ? "win" : alive(battle.bot) ? "loss" : "draw";
    } else if (battle.round >= ROUND_LIMIT) {
        const remaining = (side: BattleSide) => side.team.reduce((sum, member) => sum + member.hp / member.maxHp, 0);
        const difference = remaining(battle.player) - remaining(battle.bot);
        battle.result = Math.abs(difference) < 1e-9 ? "draw" : difference > 0 ? "win" : "loss";
        const start = log.length;
        log.push("The round limit was reached; remaining team health decides the result.");
        record(null, "end", start);
    }
    battle.log = log;
    battle.events = events;
    if (battle.result) battle.botAction = null;
    else {
        battle.round++;
        battle.botAction = computerOpponent ? botAction(battle, roll) : null;
    }
}

export function companionBattleView(battle: CompanionBattle) {
    const { botAction: _botAction, revealedBotSlots, revealedPlayerSlots: _revealedPlayerSlots, bot, ...view } = battle;
    const revealed = new Set([...(revealedBotSlots ?? []), bot.active]);
    const withImage = (member: Battler) => {
        const imageUrl = companionImageUrl(member.key, member.gender);
        const thumbnailUrl = imageUrl && companionThumbnailUrl(member.key, member.gender, false, 288);
        return { ...member, ...(imageUrl ? { imageUrl } : {}), ...(thumbnailUrl ? { thumbnailUrl } : {}) };
    };
    return {
        ...view,
        player: { ...view.player, team: view.player.team.map(withImage) },
        bot: {
            active: bot.active,
            team: bot.team.map((member, index) => revealed.has(index) ? withImage(member) : null),
        },
    };
}

export function companionDuelView(battle: CompanionBattle, side: "player" | "bot", opponent: { id: string; name: string }) {
    if (side === "player") return companionBattleView({ ...battle, opponent });
    const result = battle.result === "win" ? "loss" : battle.result === "loss" ? "win" : battle.result;
    return companionBattleView({
        ...battle, result, opponent, player: battle.bot, bot: battle.player,
        revealedBotSlots: battle.revealedPlayerSlots, revealedPlayerSlots: battle.revealedBotSlots,
        events: battle.events?.map(event => ({
            ...event, side: event.side === "player" ? "bot" : event.side === "bot" ? "player" : null,
            player: event.bot, bot: event.player,
        })),
    });
}
