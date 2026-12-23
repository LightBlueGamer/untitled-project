import { decidePokerBot } from "../../game/casino/pokerBot.js";
import {
    ABSENT_MS,
    billsStake,
    deleteLobby,
    FINISHED_TTL_MS,
    isBot,
    lobbies,
    type Lobby,
    type Member,
    POKER_TURN_MS,
    reassignHost,
    userLobby,
} from "./model.js";
import { credit, persist } from "./money.js";
import { billsRoll } from "./bills.js";
import { advance, cleanupSeats, finishHand, pokerAct, pokerIndex, startHand } from "./poker.js";

export function leaveLobby(lobby: Lobby, member: Member): void {
    if (userLobby.get(member.id) === lobby.id) {
        userLobby.delete(member.id);
    }

    if (lobby.game === "bills") {
        if (lobby.status === "waiting") {
            lobby.members = lobby.members.filter((m) => m !== member);
            credit(member.id, billsStake(lobby));
        } else if (lobby.status === "playing") {
            member.left = true;
            member.auto = true;
        } else {
            return;
        }
    } else {
        if (member.leaving) return;
        member.leaving = true;
        const state = lobby.poker;
        if (!state.active) {
            cleanupSeats(lobby);
            return;
        }
        if (!member.folded) {
            const wasTurn = lobby.members[state.turn] === member;
            member.folded = true;
            member.acted = true;
            if (wasTurn) {
                advance(lobby);
            } else if (lobby.members.filter((m) => !m.folded).length === 1) {
                finishHand(lobby, false);
            }
        }
    }

    if (
        lobby.members.length === 0 ||
        (lobby.game === "bills" && lobby.status === "waiting" && lobby.members.length === 0)
    ) {
        deleteLobby(lobby);
    } else if (lobby.hostId === member.id) {
        reassignHost(lobby);
    }
}

function botAct(lobby: Lobby, member: Member): void {
    const state = lobby.poker;
    const toCall = Math.min(state.currentBet - member.bet, member.chips);
    const live = lobby.members.filter(other => !other.folded);
    const opponents = live.filter(other => other !== member);
    const dealer = pokerIndex(lobby, state.dealer);
    const start = state.stage === "preflop"
        ? (dealer + (lobby.members.length === 2 ? 1 : 2)) % lobby.members.length
        : dealer;
    const order = Array.from({ length: lobby.members.length }, (_, i) =>
        lobby.members[(start + i + 1) % lobby.members.length]).filter(other => !other.folded);
    const position = order.indexOf(member) / Math.max(1, order.length - 1);
    const decision = decidePokerBot({
        hole: member.hole,
        board: state.community,
        opponents: opponents.map(other => ({
            bet: other.bet, chips: other.chips, observations: state.observations?.[other.id] ?? [],
        })),
        street: state.stage,
        position,
        pot: lobby.members.reduce((sum, other) => sum + Math.min(other.total, member.total + toCall), 0),
        toCall,
        currentBet: state.currentBet,
        bet: member.bet,
        chips: member.chips,
        minRaise: state.minRaise,
        maxTo: Math.min(member.bet + member.chips,
            Math.max(...opponents.filter(other => !other.allIn).map(other => other.bet + other.chips),
                state.currentBet + state.minRaise)),
        bigBlind: state.bb,
        totalChips: lobby.members.reduce((sum, other) => sum + other.chips + other.total, 0),
        canRaise: opponents.some(other => !other.allIn),
        style: member.botStyle ?? "cautious",
        temperament: member.botTemperament ?? 0,
    });
    const error = pokerAct(lobby, member, decision.action, decision.to);
    if (error !== null) {
        console.error("Poker bot action failed:", error);
        const fallbackError = pokerAct(lobby, member, "call", null);
        if (fallbackError !== null) console.error("Poker bot fallback failed:", fallbackError);
    }
}

// Advances timers: absent players, turn timeouts, automatic next hands and clean-up.
function tick(lobby: Lobby): void {
    const now = Date.now();

    for (const member of [...lobby.members]) {
        if (isBot(member.id)) continue;
        if (!member.left && !member.leaving && now - member.lastSeen > ABSENT_MS) {
            if (lobby.status === "finished") {
                member.left = true;
            } else {
                leaveLobby(lobby, member);
            }
        }
    }
    if (!lobbies.has(lobby.id)) return;

    if (lobby.status === "finished") {
        if (now - lobby.finishedAt > FINISHED_TTL_MS) deleteLobby(lobby);
        return;
    }

    if (lobby.game === "bills") {
        if (lobby.status === "playing" && now > lobby.bills.deadline) {
            const roller = lobby.members[lobby.bills.turn];
            if (!roller.left) roller.auto = true;
            billsRoll(lobby);
        }
        return;
    }

    const state = lobby.poker;
    if (state.active && now > state.deadline) {
        const member = lobby.members[state.turn];
        if (member) {
            pokerAct(lobby, member, member.bet >= state.currentBet ? "call" : "fold", null);
        }
    } else if (state.active) {
        const member = lobby.members[state.turn];
        // The deadline is reset whenever the turn changes, so it marks when the turn began.
        if (member && isBot(member.id) && now >= state.deadline - POKER_TURN_MS + 1500) {
            botAct(lobby, member);
        }
    } else if (!state.active && lobby.status === "playing" && now > state.nextHandAt) {
        startHand(lobby);
    }
}

let lobbyLoop: ReturnType<typeof setInterval> | undefined;

/** Starts the 1s lobby tick and persistence loop. Safe to call more than once. */
export function startLobbyLoop(): void {
    if (lobbyLoop) return;
    lobbyLoop = setInterval(() => {
        for (const lobby of [...lobbies.values()]) {
            try {
                tick(lobby);
            } catch (error) {
                console.error("Lobby tick failed:", error);
            }
        }
        void persist();
    }, 1000);
    lobbyLoop.unref();
}

/** Stops the lobby loop and writes one final snapshot. */
export async function stopLobbyLoop(): Promise<void> {
    if (lobbyLoop) clearInterval(lobbyLoop);
    lobbyLoop = undefined;
    await persist();
}
