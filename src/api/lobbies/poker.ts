import { applyHousePayoutBonus, recordBets } from "../casino/shared.js";
import { bestHand, compareScores, HAND_NAMES } from "../../game/casino/pokerHands.js";
import type { Observation } from "../../game/casino/houseLearnsLearning.js";
import {
    deleteLobby,
    isBot,
    lobbies,
    type Lobby,
    type Member,
    newDeck,
    POKER_MIN_PLAYERS,
    POKER_NEXT_HAND_MS,
    POKER_TURN_MS,
    type PokerActionSound,
    type PokerState,
    reassignHost,
    userLobby,
} from "./model.js";
import { background, credit } from "./money.js";

export function pokerIndex(lobby: Lobby, id: string | null): number {
    return lobby.members.findIndex((member) => member.id === id);
}

export function post(member: Member, amount: number): void {
    const paid = Math.min(amount, member.chips);
    member.chips -= paid;
    member.bet += paid;
    member.total += paid;
    if (member.chips === 0) {
        member.allIn = true;
    }
}

function recordPokerSound(state: PokerState, move: PokerActionSound["move"], member: Member): void {
    const seq = state.actionSoundSeq = (state.actionSoundSeq ?? 0) + 1;
    const actions = state.actionSounds ??= [];
    actions.push({ seq, move, allIn: member.allIn });
    if (actions.length > 100) actions.shift();
}

function nextToAct(lobby: Lobby, from: number): number {
    const { members } = lobby;
    for (let i = 1; i <= members.length; i++) {
        const index = (from + i) % members.length;
        if (!members[index].folded && !members[index].allIn) return index;
    }
    return -1;
}

// Removes members who left or busted, paying out their remaining chips.
export function cleanupSeats(lobby: Lobby): void {
    lobby.members = lobby.members.filter((member) => {
        if (member.chips > 0 && !member.leaving) {
            return true;
        }
        const payout = lobby.solo && !isBot(member.id)
            ? applyHousePayoutBonus(
                member.chips,
                Math.max(1, member.invested),
                lobby.casinoPayoutMultiplier ?? 1,
            )
            : member.chips;
        credit(member.id, payout);
        if (!isBot(member.id)) {
            background(
                recordBets(member.id, "poker", [
                    { bet: Math.max(1, member.invested), payout },
                ], member.username ?? member.name),
            );
        }
        if (userLobby.get(member.id) === lobby.id) {
            userLobby.delete(member.id);
        }
        return false;
    });
    if (lobby.members.every((member) => isBot(member.id))) {
        deleteLobby(lobby);
    } else if (!lobby.members.some((member) => member.id === lobby.hostId)) {
        reassignHost(lobby);
    }
}

export function startHand(lobby: Lobby): void {
    const state = lobby.poker;
    cleanupSeats(lobby);
    if (!lobbies.has(lobby.id)) return;
    const { members } = lobby;
    if (members.length < POKER_MIN_PLAYERS) {
        state.active = false;
        lobby.status = "waiting";
        return;
    }

    lobby.status = "playing";
    state.handNo++;
    state.stage = "preflop";
    state.community = [];
    state.deck = newDeck();
    state.result = null;
    state.observations = {};
    state.actionSounds = [];
    state.actionSoundSeq = 0;
    state.active = true;
    for (const member of members) {
        member.bet = 0;
        member.total = 0;
        member.folded = false;
        member.allIn = false;
        member.acted = false;
        member.hole = [];
    }

    const count = members.length;
    const dealer = (pokerIndex(lobby, state.dealer) + 1) % count;
    state.dealer = members[dealer].id;
    const smallBlind = count === 2 ? dealer : (dealer + 1) % count;
    const bigBlind = (smallBlind + 1) % count;
    post(members[smallBlind], state.sb);
    recordPokerSound(state, "blind", members[smallBlind]);
    post(members[bigBlind], state.bb);
    recordPokerSound(state, "blind", members[bigBlind]);
    state.currentBet = Math.max(members[smallBlind].bet, members[bigBlind].bet);
    state.minRaise = state.bb;
    for (const member of members) {
        member.hole = [state.deck.pop()!, state.deck.pop()!];
    }
    state.turn = nextToAct(lobby, bigBlind);
    state.deadline = Date.now() + POKER_TURN_MS;
    advance(lobby, true);
}

export function finishHand(lobby: Lobby, showdown: boolean): void {
    const state = lobby.poker;
    const { members } = lobby;
    const live = members.filter((member) => !member.folded);
    const won = new Map<string, number>();
    const hands: Record<string, string> = {};
    const scores = new Map<string, number[]>();

    if (showdown) {
        for (const member of live) {
            const score = bestHand([...member.hole, ...state.community]);
            scores.set(member.id, score);
            hands[member.id] = HAND_NAMES[score[0]];
        }
        const levels = [
            ...new Set(members.filter((m) => m.total > 0).map((m) => m.total)),
        ].sort((a, b) => a - b);
        let previous = 0;
        for (const level of levels) {
            const contributors = members.filter((m) => m.total > previous);
            const amount = contributors.reduce(
                (sum, m) => sum + Math.min(m.total, level) - previous,
                0,
            );
            previous = level;
            let eligible = live.filter((m) => m.total >= level);
            if (eligible.length === 0) eligible = live;
            let top = [eligible[0]];
            for (const member of eligible.slice(1)) {
                const diff = compareScores(scores.get(member.id)!, scores.get(top[0].id)!);
                if (diff > 0) top = [member];
                else if (diff === 0) top.push(member);
            }
            const share = Math.floor(amount / top.length);
            let remainder = amount - share * top.length;
            for (const member of top) {
                const extra = remainder > 0 ? 1 : 0;
                remainder -= extra;
                won.set(member.id, (won.get(member.id) ?? 0) + share + extra);
            }
        }
    } else {
        won.set(
            live[0].id,
            members.reduce((sum, m) => sum + m.total, 0),
        );
    }

    for (const member of members) {
        member.chips += won.get(member.id) ?? 0;
        member.bet = 0;
    }
    state.result = {
        showdown,
        hands,
        winners: [...won.entries()].map(([id, amount]) => ({
            id,
            amount,
            hand: hands[id] ?? null,
        })),
    };
    delete state.observations;
    state.active = false;
    state.turn = -1;
    state.nextHandAt = Date.now() + POKER_NEXT_HAND_MS;
}

// Moves play on after an action (or the start of a hand). Returns nothing; mutates the lobby.
export function advance(lobby: Lobby, fromStart = false): void {
    const state = lobby.poker;
    const { members } = lobby;
    const live = members.filter((member) => !member.folded);
    if (live.length === 1) {
        finishHand(lobby, false);
        return;
    }

    const needsAction = (member: Member) =>
        !member.folded && !member.allIn && (!member.acted || member.bet < state.currentBet);
    if (members.some(needsAction)) {
        if (!fromStart) {
            for (let i = 1; i <= members.length; i++) {
                const index = (state.turn + i) % members.length;
                if (needsAction(members[index])) {
                    state.turn = index;
                    break;
                }
            }
        } else if (state.turn < 0 || !needsAction(members[state.turn])) {
            state.turn = members.findIndex(needsAction);
        }
        state.deadline = Date.now() + POKER_TURN_MS;
        return;
    }

    for (;;) {
        if (state.stage === "river") {
            finishHand(lobby, true);
            return;
        }
        if (state.stage === "preflop") {
            state.stage = "flop";
            state.community.push(state.deck.pop()!, state.deck.pop()!, state.deck.pop()!);
        } else {
            state.stage = state.stage === "flop" ? "turn" : "river";
            state.community.push(state.deck.pop()!);
        }
        for (const member of members) {
            member.bet = 0;
            member.acted = false;
        }
        state.currentBet = 0;
        state.minRaise = state.bb;
        const able = live.filter((member) => !member.allIn);
        if (able.length >= 2) {
            state.turn = nextToAct(lobby, pokerIndex(lobby, state.dealer));
            state.deadline = Date.now() + POKER_TURN_MS;
            return;
        }
    }
}

export function pokerAct(
    lobby: Lobby,
    member: Member,
    action: string,
    to: unknown,
): string | null {
    const state = lobby.poker;
    const facing = state.currentBet > member.bet;
    const owed = Math.min(state.currentBet - member.bet, member.chips);
    const previousBet = state.currentBet;
    const pot = lobby.members.reduce((sum, other) => sum + other.total, 0);
    const observe = (move: Observation["move"], target = previousBet) => {
        if (!lobby.solo) return;
        const raised = move === "raise" ? target - previousBet : 0;
        const observation: Observation = {
            street: state.stage, move, facing, large: raised > 0 && raised >= pot / 2,
            ...(raised > 0 && raised >= pot ? { overbet: true } : {}),
        };
        ((state.observations ??= {})[member.id] ??= []).push(observation);
    };
    if (action === "fold") {
        member.folded = true;
        member.acted = true;
        observe("fold");
        recordPokerSound(state, "fold", member);
    } else if (action === "call") {
        post(member, state.currentBet - member.bet);
        member.acted = true;
        observe("call");
        recordPokerSound(state, owed > 0 ? "call" : "check", member);
    } else if (action === "raise") {
        if (typeof to !== "number" || !Number.isSafeInteger(to)) {
            return "Raise amount must be a whole number";
        }
        const maxTo = member.bet + member.chips;
        const target = Math.min(to, maxTo);
        if (target <= state.currentBet) {
            if (target === maxTo) {
                post(member, state.currentBet - member.bet);
                member.acted = true;
                observe("call");
                recordPokerSound(state, owed > 0 ? "call" : "check", member);
                advance(lobby);
                return null;
            }
            return "Raise must be higher than the current bet";
        }
        if (target < maxTo && target < state.currentBet + state.minRaise) {
            return `Minimum raise is to ${state.currentBet + state.minRaise}`;
        }
        const size = target - state.currentBet;
        if (size >= state.minRaise) {
            state.minRaise = size;
        }
        post(member, target - member.bet);
        state.currentBet = target;
        for (const other of lobby.members) {
            if (other !== member && !other.folded && !other.allIn) {
                other.acted = false;
            }
        }
        member.acted = true;
        observe("raise", target);
        recordPokerSound(state, "raise", member);
    } else {
        return "Unknown action";
    }
    advance(lobby);
    return null;
}
