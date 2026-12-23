import { randomInt } from "node:crypto";
import { recordBets } from "../casino/shared.js";
import {
    BILLS_AUTO_MS,
    BILLS_PER_PLAYER,
    BILLS_TURN_MS,
    billsStake,
    type Face,
    FACES,
    type Lobby,
    userLobby,
} from "./model.js";
import { background, credit } from "./money.js";

export function startBills(lobby: Lobby): void {
    const state = lobby.bills;
    lobby.status = "playing";
    for (const member of lobby.members) {
        member.bills = BILLS_PER_PLAYER;
    }
    state.center = 0;
    state.inPlay = lobby.members.length * BILLS_PER_PLAYER;
    state.turn = randomInt(lobby.members.length);
    state.phase = "main";
    state.lastRoll = null;
    state.winner = null;
    state.rolls = 0;
    state.deadline = Date.now() + BILLS_TURN_MS;
}

function finishBills(lobby: Lobby, winnerId: string): void {
    const stake = billsStake(lobby);
    const pot = stake * lobby.members.length;
    lobby.bills.winner = winnerId;
    lobby.status = "finished";
    lobby.finishedAt = Date.now();
    credit(winnerId, pot);
    for (const member of lobby.members) {
        background(
            recordBets(member.id, "bills", [
                { bet: stake, payout: member.id === winnerId ? pot : 0 },
            ], member.username ?? member.name),
        );
        if (userLobby.get(member.id) === lobby.id) {
            userLobby.delete(member.id);
        }
    }
}

function nextBillsHolder(lobby: Lobby, from: number): number {
    const { members } = lobby;
    for (let i = 1; i <= members.length; i++) {
        const index = (from + i) % members.length;
        if (members[index].bills > 0) return index;
    }
    return from;
}

export function billsRoll(lobby: Lobby): void {
    const state = lobby.bills;
    const { members } = lobby;
    const count = members.length;
    const seat = state.turn;
    const roller = members[seat];
    const roll = (): Face => FACES[randomInt(FACES.length)];
    const dice: Face[] = [];
    state.rolls++;

    if (state.phase === "main") {
        const dieCount = Math.min(BILLS_PER_PLAYER, roller.bills);
        for (let i = 0; i < dieCount && state.inPlay > 1; i++) {
            const face = roll();
            dice.push(face);
            if (face === "left" || face === "right") {
                const target = (seat + (face === "left" ? 1 : count - 1)) % count;
                roller.bills--;
                members[target].bills++;
            } else if (face === "star") {
                roller.bills--;
                state.center++;
                state.inPlay--;
            }
        }
        state.lastRoll = { id: roller.id, name: roller.name, dice, phase: "main" };
        if (state.inPlay <= 1) {
            state.phase = "final";
            state.turn = members.findIndex((member) => member.bills > 0);
        } else {
            state.turn = nextBillsHolder(lobby, seat);
        }
    } else {
        const face = roll();
        dice.push(face);
        state.lastRoll = { id: roller.id, name: roller.name, dice, phase: "final" };
        if (face === "circle") {
            finishBills(lobby, roller.id);
            return;
        }
        if (face === "left" || face === "right") {
            const target = (seat + (face === "left" ? 1 : count - 1)) % count;
            roller.bills--;
            members[target].bills++;
            state.turn = target;
        }
    }

    const next = members[state.turn];
    state.deadline = Date.now() + (next.auto || next.left ? BILLS_AUTO_MS : BILLS_TURN_MS);
}
