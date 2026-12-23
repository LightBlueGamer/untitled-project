import { randomBytes, randomInt } from "node:crypto";
import { Router } from "express";
import type { PoolClient } from "pg";
import { getPool } from "../core/database.js";
import Player from "../classes/Player.js";
import { adjustBalance, applyHousePayoutBonus, recordBets } from "./casino.js";
import { profileNameEvents } from "../web/profileNameEvents.js";
import { isCasinoViewEnabled } from "../web/debugSettings.js";
import { bestHand, compareScores, currentHandName, estimatePokerEquity, HAND_NAMES, showdownWinners } from "../game/casino/pokerHands.js";
import { decidePokerBot, POKER_BOT_STYLES, type PokerBotStyle } from "../game/casino/pokerBot.js";
import type { Observation } from "../game/casino/houseLearnsLearning.js";

// Multiplayer lobbies live in memory, so they are lost if the server restarts.

type LobbyGame = "bills" | "poker";
type Face = "circle" | "star" | "left" | "right";
type Card = { rank: string; suit: string };

const FACES: Face[] = ["circle", "star", "left", "right"];
const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
const SUITS = ["♠", "♥", "♦", "♣"];

const BILLS_PER_PLAYER = 3;
const BILLS_MIN_PLAYERS = 2;
const BILLS_MAX_PLAYERS = 8;
const BILLS_TURN_MS = 20_000;
const BILLS_AUTO_MS = 1_200;

const POKER_MIN_PLAYERS = 2;
const POKER_MAX_PLAYERS = 6;
const POKER_MIN_BUY_IN = 20;
const POKER_TURN_MS = 45_000;
const POKER_NEXT_HAND_MS = 7_000;

const ABSENT_MS = 3 * 60_000;
const FINISHED_TTL_MS = 5 * 60_000;
const MAX_LOBBIES = 200;

interface Member {
    id: string;
    name: string;
    username?: string;
    lastSeen: number;
    left: boolean;
    auto: boolean;
    // Pass the Bills
    bills: number;
    // Poker
    chips: number;
    invested: number;
    bet: number;
    total: number;
    folded: boolean;
    allIn: boolean;
    acted: boolean;
    leaving: boolean;
    hole: Card[];
    botStyle?: PokerBotStyle;
    botTemperament?: number;
}

interface BillsState {
    center: number;
    inPlay: number;
    turn: number;
    phase: "main" | "final";
    lastRoll: { id: string; name: string; dice: Face[]; phase: "main" | "final" } | null;
    winner: string | null;
    deadline: number;
    rolls: number;
}

interface PokerResult {
    showdown: boolean;
    winners: { id: string; amount: number; hand: string | null }[];
    hands: Record<string, string>;
}

interface PokerActionSound {
    seq: number;
    move: "blind" | "fold" | "check" | "call" | "raise";
    allIn: boolean;
}

interface PokerState {
    stage: "preflop" | "flop" | "turn" | "river";
    community: Card[];
    deck: Card[];
    dealer: string | null;
    turn: number;
    currentBet: number;
    minRaise: number;
    active: boolean;
    handNo: number;
    deadline: number;
    nextHandAt: number;
    result: PokerResult | null;
    sb: number;
    bb: number;
    observations?: Record<string, Observation[]>;
    actionSounds?: PokerActionSound[];
    actionSoundSeq?: number;
}

interface Lobby {
    id: string;
    game: LobbyGame;
    hostId: string;
    bet: number; // Bills: per bill. Poker: buy-in.
    maxPlayers: number;
    status: "waiting" | "playing" | "finished";
    members: Member[];
    createdAt: number;
    finishedAt: number;
    bills: BillsState;
    poker: PokerState;
    solo?: boolean;
    casinoPayoutMultiplier?: number;
}

const lobbies = new Map<string, Lobby>();
const userLobby = new Map<string, string>();

profileNameEvents.on("changed", (userId, name) => {
    for (const lobby of lobbies.values()) {
        const member = lobby.members.find(item => item.id === userId);
        if (member) member.name = name;
        if (lobby.bills.lastRoll?.id === userId) lobby.bills.lastRoll.name = name;
    }
});
const busyUsers = new Set<string>();

function newMember(id: string, name: string): Member {
    return {
        id,
        name,
        lastSeen: Date.now(),
        left: false,
        auto: false,
        bills: 0,
        chips: 0,
        invested: 0,
        bet: 0,
        total: 0,
        folded: false,
        allIn: false,
        acted: false,
        leaving: false,
        hole: [],
    };
}

const isBot = (id: string) => id.startsWith("bot:");

const BOT_NAMES = [
    "Ace", "Blaze", "Clover", "Dusty", "Echo", "Fable", "Ginger", "Hawk",
    "Indigo", "Jinx", "Kismet", "Lucky", "Maverick", "Nova", "Onyx", "Piper",
];

function addBot(lobby: Lobby, style: PokerBotStyle, temperament: number, playerName?: string): void {
    const used = new Set(lobby.members.map((member) => member.name));
    const free = BOT_NAMES.filter((name) => !used.has(`${name} 🤖`));
    const pool = free.length > 0 ? free : BOT_NAMES;
    const name = playerName ?? pool[randomInt(pool.length)];
    const bot = newMember(`bot:${randomBytes(4).toString("hex")}`, `${name} 🤖`);
    bot.botStyle = style;
    bot.botTemperament = temperament;
    bot.chips = lobby.bet;
    bot.invested = lobby.bet;
    lobby.members.push(bot);
}

function background(task: Promise<unknown>): void {
    task.catch((error) => console.error("Recording lobby bets failed:", error));
}

let pendingCredits = new Map<string, number>();

function credit(userId: string, amount: number): void {
    if (amount > 0 && !isBot(userId)) {
        pendingCredits.set(userId, (pendingCredits.get(userId) ?? 0) + amount);
    }
}

async function inTransaction<T>(task: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const result = await task(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
    } finally {
        client.release();
    }
}

async function chargeEntry(userId: string, lobbyId: string, cost: number): Promise<number | null> {
    const balance = await inTransaction(async client => {
        const balance = await adjustBalance(userId, -cost, cost, client);
        if (balance === null) return null;
        await client.query(
            `INSERT INTO casino_lobby_escrow (lobby_id, user_id, amount) VALUES ($1, $2, $3)
             ON CONFLICT (lobby_id, user_id) DO UPDATE SET amount = casino_lobby_escrow.amount + EXCLUDED.amount`,
            [lobbyId, userId, cost],
        );
        return balance;
    });
    if (balance !== null) await Player.invalidate(userId);
    return balance;
}

async function refundEntry(userId: string, lobbyId: string, cost: number): Promise<void> {
    await inTransaction(async client => {
        await client.query(`DELETE FROM casino_lobby_escrow WHERE lobby_id = $1 AND user_id = $2`, [lobbyId, userId]);
        await adjustBalance(userId, cost, 0, client);
    });
    await Player.invalidate(userId);
}

const billsStake = (lobby: Lobby) => lobby.bet * BILLS_PER_PLAYER;
const entryCost = (lobby: Lobby) =>
    lobby.game === "bills" ? billsStake(lobby) : lobby.bet;

function newDeck(): Card[] {
    const deck = RANKS.flatMap((rank) => SUITS.map((suit) => ({ rank, suit })));
    for (let i = deck.length - 1; i > 0; i--) {
        const j = randomInt(i + 1);
        [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    return deck;
}

// Lobby lifecycle

function newLobby(game: LobbyGame, host: Member, bet: number, maxPlayers: number): Lobby {
    return {
        id: randomBytes(4).toString("hex"),
        game,
        hostId: host.id,
        bet,
        maxPlayers,
        status: "waiting",
        members: [host],
        createdAt: Date.now(),
        finishedAt: 0,
        bills: {
            center: 0,
            inPlay: 0,
            turn: 0,
            phase: "main",
            lastRoll: null,
            winner: null,
            deadline: 0,
            rolls: 0,
        },
        poker: {
            stage: "preflop",
            community: [],
            deck: [],
            dealer: null,
            turn: -1,
            currentBet: 0,
            minRaise: 0,
            active: false,
            handNo: 0,
            deadline: 0,
            nextHandAt: 0,
            result: null,
            sb: Math.max(1, Math.floor(bet / 20)),
            bb: Math.max(1, Math.floor(bet / 20)) * 2,
        },
    };
}

function deleteLobby(lobby: Lobby): void {
    lobbies.delete(lobby.id);
    for (const member of lobby.members) {
        if (userLobby.get(member.id) === lobby.id) {
            userLobby.delete(member.id);
        }
    }
}

function reassignHost(lobby: Lobby): void {
    const next = lobby.members.find(
        (member) => !member.left && !member.leaving && !isBot(member.id),
    );
    if (next) {
        lobby.hostId = next.id;
    }
}

// Pass the Bills

function startBills(lobby: Lobby): void {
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

function billsRoll(lobby: Lobby): void {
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

// Poker

function pokerIndex(lobby: Lobby, id: string | null): number {
    return lobby.members.findIndex((member) => member.id === id);
}

function post(member: Member, amount: number): void {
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
function cleanupSeats(lobby: Lobby): void {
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

function startHand(lobby: Lobby): void {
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

function finishHand(lobby: Lobby, showdown: boolean): void {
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
function advance(lobby: Lobby, fromStart = false): void {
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

function pokerAct(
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

// Leaving

function leaveLobby(lobby: Lobby, member: Member): void {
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

// Persistence: lobbies (and the money escrowed in them) survive restarts.
const savedSnapshots = new Map<string, string>();
let saveChain: Promise<void> = Promise.resolve();
let queuedSave: Promise<void> | undefined;

function persist(): Promise<void> {
    if (queuedSave) return queuedSave;
    const pending = saveChain
        .then(async () => {
            queuedSave = undefined;
            const present = new Set<string>();
            const changed: { id: string; json: string }[] = [];
            const seated: { lobbyId: string; userId: string }[] = [];
            for (const lobby of [...lobbies.values()]) {
                present.add(lobby.id);
                const json = JSON.stringify(lobby);
                if (savedSnapshots.get(lobby.id) === json) continue;
                changed.push({ id: lobby.id, json });
                for (const member of lobby.members) {
                    if (!isBot(member.id)) seated.push({ lobbyId: lobby.id, userId: member.id });
                }
            }
            const removed = [...savedSnapshots.keys()].filter(id => !present.has(id));
            const credits = pendingCredits;
            pendingCredits = new Map();
            if (changed.length === 0 && removed.length === 0 && credits.size === 0) return;
            try {
                await inTransaction(async client => {
                    if (changed.length > 0) {
                        await client.query(
                            `INSERT INTO casino_lobbies (id, data)
                             SELECT * FROM unnest($1::text[], $2::jsonb[])
                             ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`,
                            [changed.map(lobby => lobby.id), changed.map(lobby => lobby.json)],
                        );
                    }
                    if (seated.length > 0) {
                        await client.query(
                            `DELETE FROM casino_lobby_escrow
                             WHERE (lobby_id, user_id) IN (SELECT * FROM unnest($1::text[], $2::text[]))`,
                            [seated.map(seat => seat.lobbyId), seated.map(seat => seat.userId)],
                        );
                    }
                    if (removed.length > 0) {
                        await client.query(`DELETE FROM casino_lobbies WHERE id = ANY($1::text[])`, [removed]);
                    }
                    for (const [userId, amount] of credits) {
                        if (await adjustBalance(userId, amount, 0, client) === null) {
                            console.error(`Lobby payout of ${amount} skipped: player ${userId} not found`);
                        }
                    }
                });
            } catch (error) {
                for (const [userId, amount] of credits) credit(userId, amount);
                throw error;
            }
            for (const { id, json } of changed) savedSnapshots.set(id, json);
            for (const id of removed) savedSnapshots.delete(id);
            await Promise.all([...credits.keys()].map(userId => Player.invalidate(userId)));
        })
        .catch((error) => console.error("Saving lobbies failed:", error));
    queuedSave = pending;
    saveChain = pending;
    return pending;
}

export async function restoreLobbies(): Promise<void> {
    const { rows } = await getPool().query<{ id: string; data: Lobby & { botDifficulty?: unknown } }>(
        `SELECT id, data FROM casino_lobbies`,
    );
    const now = Date.now();
    for (const { data: lobby } of rows) {
        delete lobby.botDifficulty;
        // Give everyone a fresh window to reconnect and act after the downtime.
        for (const member of lobby.members) {
            member.lastSeen = now;
            if (isBot(member.id)) {
                const index = lobby.members.filter(other => isBot(other.id)).indexOf(member);
                member.botStyle ??= POKER_BOT_STYLES[index % POKER_BOT_STYLES.length];
                member.botTemperament ??= (index - 2) * 0.03;
            }
        }
        lobby.bills.deadline = now + BILLS_TURN_MS;
        lobby.poker.deadline = now + POKER_TURN_MS;
        lobby.poker.nextHandAt = now + POKER_NEXT_HAND_MS;
        lobbies.set(lobby.id, lobby);
        savedSnapshots.set(lobby.id, JSON.stringify(lobby));
        if (lobby.status !== "finished") {
            for (const member of lobby.members) {
                if (!member.left && !member.leaving) {
                    userLobby.set(member.id, lobby.id);
                }
            }
        }
    }
    if (rows.length > 0) {
        console.log(`Restored ${rows.length} casino lobbies`);
    }
    await settleEscrow();
}

async function settleEscrow(): Promise<void> {
    const refunded = await inTransaction(async client => {
        const { rows } = await client.query<{ lobby_id: string; user_id: string; amount: string }>(
            `DELETE FROM casino_lobby_escrow RETURNING lobby_id, user_id, amount`,
        );
        const refunds: string[] = [];
        for (const row of rows) {
            if (lobbies.get(row.lobby_id)?.members.some(member => member.id === row.user_id)) continue;
            await adjustBalance(row.user_id, Number(row.amount), 0, client);
            refunds.push(row.user_id);
        }
        return refunds;
    });
    if (refunded.length > 0) {
        console.log(`Refunded ${refunded.length} interrupted lobby entries`);
        await Promise.all(refunded.map(userId => Player.invalidate(userId)));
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

// Views

function summary(lobby: Lobby) {
    const host = lobby.members.find((member) => member.id === lobby.hostId);
    const joinable =
        !lobby.solo &&
        lobby.members.length < lobby.maxPlayers &&
        (lobby.game === "bills"
            ? lobby.status === "waiting"
            : lobby.status === "waiting" || !lobby.poker.active);
    return {
        id: lobby.id,
        game: lobby.game,
        hostName: host?.name ?? "?",
        players: lobby.members.length,
        maxPlayers: lobby.maxPlayers,
        bet: lobby.bet,
        cost: entryCost(lobby),
        status: lobby.status,
        joinable,
    };
}

const equityCache = new WeakMap<PokerState, { key: string; equity: Record<string, number> }>();

function view(lobby: Lobby, userId: string, casinoView: boolean) {
    const base = {
        ...summary(lobby),
        you: userId,
        now: Date.now(),
        hostId: lobby.hostId,
        solo: Boolean(lobby.solo),
        casinoPayoutMultiplier: lobby.solo ? lobby.casinoPayoutMultiplier ?? 1 : undefined,
    };

    if (lobby.game === "bills") {        const state = lobby.bills;
        const stake = billsStake(lobby);
        return {
            ...base,
            stake,
            pot: stake * lobby.members.length,
            members: lobby.members.map((member) => ({
                id: member.id,
                name: member.name,
                bills: lobby.status === "waiting" ? 0 : member.bills,
                left: member.left,
            })),
            bills: {
                center: state.center,
                turnId: lobby.status === "playing" ? lobby.members[state.turn]?.id : null,
                phase: state.phase,
                lastRoll: state.lastRoll,
                winner: state.winner,
                rolls: state.rolls,
                deadline: state.deadline,
            },
        };
    }

    const state = lobby.poker;
    const me = lobby.members.find((member) => member.id === userId);
    const reveal = Boolean(state.result?.showdown) && !state.active;
    const turnMember = state.active ? lobby.members[state.turn] : undefined;
    const upcoming = state.deck.slice(-(5 - state.community.length)).reverse().slice(0, 5 - state.community.length);
    let equity: Record<string, number> | undefined;
    if (casinoView && state.active) {
        const key = JSON.stringify([state.community, lobby.members.map(member => [member.id, member.hole, member.folded])]);
        let cached = equityCache.get(state);
        if (!cached || cached.key !== key) {
            cached = { key, equity: estimatePokerEquity(lobby.members, state.community) };
            equityCache.set(state, cached);
        }
        equity = cached.equity;
    }
    return {
        ...base,
        poker: {
            stage: state.stage,
            community: state.community,
            pot: lobby.members.reduce((sum, member) => sum + member.total, 0),
            currentBet: state.currentBet,
            minRaiseTo: state.currentBet + state.minRaise,
            toCall: me ? Math.min(state.currentBet - me.bet, me.chips) : 0,
            maxTo: me ? me.bet + me.chips : 0,
            active: state.active,
            handNo: state.handNo,
            turnId: turnMember?.id ?? null,
            deadline: state.deadline,
            nextHandAt: state.nextHandAt,
            dealerId: state.dealer,
            sb: state.sb,
            bb: state.bb,
            result: state.result,
            actionSounds: state.actionSounds ?? [],
            myHole: me?.hole ?? [],
            ...(casinoView && state.active ? {
                upcomingCommunity: upcoming,
                predictedWinners: showdownWinners(lobby.members, [...state.community, ...upcoming]),
            } : {}),
            seats: lobby.members.map((member) => ({
                id: member.id,
                name: member.name,
                chips: member.chips,
                bet: member.bet,
                folded: member.folded,
                allIn: member.allIn,
                leaving: member.leaving,
                bot: isBot(member.id),
                ...(casinoView && member.botStyle ? { botStyle: member.botStyle } : {}),
                inHand: state.active || reveal ? member.hole.length > 0 : false,
                hole:
                    member.id === userId || (casinoView && state.active) || (reveal && !member.folded) ? member.hole : [],
                ...(state.active && member.hole.length && (member.id === userId || casinoView) ? {
                    currentHand: currentHandName([...member.hole, ...state.community]),
                } : {}),
                ...(equity && Object.hasOwn(equity, member.id) ? { equity: equity[member.id] } : {}),
            })),
        },
    };
}

// Routes

const lobbiesRouter = Router();

lobbiesRouter.use(async (_request, response, next) => {
    try {
        response.locals.casinoView = response.locals.isDeveloper && await isCasinoViewEnabled();
        next();
    } catch (error) {
        next(error);
    }
});

// Save right after any state-changing request has been answered.
lobbiesRouter.use((request, response, next) => {
    if (request.method !== "GET") {
        response.on("finish", () => void persist());
    }
    next();
});

async function playerName(userId: string): Promise<string> {
    const result = await getPool().query<{ name: string | null }>(
        `SELECT data->>'name' AS name FROM players WHERE id = $1`,
        [userId],
    );
    return result.rows[0]?.name || "Player";
}

function isWholeNumber(value: unknown, min: number): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= min;
}

lobbiesRouter.get("/", (request, response) => {
    const game = request.query.game;
    const list = [...lobbies.values()]
        .filter((lobby) => lobby.status !== "finished" && !lobby.solo)
        .filter((lobby) => game === undefined || lobby.game === game)
        .map(summary)
        .sort((a, b) => Number(b.joinable) - Number(a.joinable));
    response.json({ lobbies: list });
});

lobbiesRouter.get("/mine", (_request, response) => {
    const userId: string = response.locals.userId;
    const lobby = lobbies.get(userLobby.get(userId) ?? "");
    const member = lobby?.members.find((m) => m.id === userId);
    if (!lobby || !member) {
        response.json({ lobby: null });
        return;
    }
    member.lastSeen = Date.now();
    response.json({ lobby: view(lobby, userId, response.locals.casinoView) });
});

lobbiesRouter.post("/", async (request, response) => {
    const userId: string = response.locals.userId;
    const { game, bet, maxPlayers, bots }: Record<string, unknown> = request.body ?? {};
    const botCount = game === "poker" && typeof bots === "number" ? Math.floor(bots) : 0;

    if (game !== "bills" && game !== "poker") {
        response.status(400).json({ error: "Unknown game" });
        return;
    }
    const minPlayers = game === "bills" ? BILLS_MIN_PLAYERS : POKER_MIN_PLAYERS;
    const maxAllowed = game === "bills" ? BILLS_MAX_PLAYERS : POKER_MAX_PLAYERS;
    if (!isWholeNumber(bet, game === "poker" ? POKER_MIN_BUY_IN : 1)) {
        response.status(400).json({
            error:
                game === "poker"
                    ? `Buy-in must be a whole number of at least ${POKER_MIN_BUY_IN}`
                    : "Bet must be a whole number of at least 1",
        });
        return;
    }
    if (
        !isWholeNumber(maxPlayers, minPlayers) ||
        maxPlayers > maxAllowed
    ) {
        response
            .status(400)
            .json({ error: `Players must be between ${minPlayers} and ${maxAllowed}` });
        return;
    }
    if (botCount < 0 || botCount > maxPlayers - 1 || (botCount > 0 && botCount !== maxPlayers - 1)) {
        response.status(400).json({ error: "Invalid number of bots" });
        return;
    }
    const cost = game === "bills" ? bet * BILLS_PER_PLAYER : bet;
    if (!Number.isSafeInteger(cost)) {
        response.status(400).json({ error: "Bet is too large" });
        return;
    }
    if (userLobby.has(userId) || busyUsers.has(userId)) {
        response.status(400).json({ error: "You are already in a lobby" });
        return;
    }
    if (lobbies.size >= MAX_LOBBIES) {
        response.status(400).json({ error: "Too many open lobbies" });
        return;
    }

    busyUsers.add(userId);
    try {
        const name = await playerName(userId);
        const player = botCount > 0 ? await Player.findById(userId) : null;
        if (botCount > 0 && !player) {
            response.status(404).json({ error: "Player not found" });
            return;
        }
        const casinoPayoutMultiplier = player?.casinoPayoutMultiplier ?? 1;
        if (botCount > 0 && !Number.isSafeInteger(
            applyHousePayoutBonus(cost * maxPlayers, cost, casinoPayoutMultiplier),
        )) {
            response.status(400).json({ error: "Potential payout is too large" });
            return;
        }
        let botNames: string[] = [];
        if (botCount > 0) {
            const result = await getPool().query<{ name: string }>(
                `SELECT name FROM (
                     SELECT DISTINCT ON (lower(btrim(data->>'name'))) btrim(data->>'name') AS name
                     FROM players
                     WHERE id <> $1 AND btrim(COALESCE(data->>'name', '')) <> ''
                       AND lower(btrim(data->>'name')) <> lower(btrim($3::text))
                     ORDER BY lower(btrim(data->>'name')), btrim(data->>'name')
                 ) names
                 ORDER BY random()
                 LIMIT $2`,
                [userId, botCount, name],
            );
            botNames = result.rows.map(row => row.name);
        }
        const member = newMember(userId, name);
        member.username = response.locals.username;
        if (game === "poker") {
            member.chips = cost;
            member.invested = cost;
        }
        const lobby = newLobby(game, member, bet, maxPlayers);
        const balance = await chargeEntry(userId, lobby.id, cost);
        if (balance === null) {
            response.status(400).json({ error: "Insufficient balance" });
            return;
        }
        const styleOffset = botCount > 0 ? randomInt(POKER_BOT_STYLES.length) : 0;
        for (let i = 0; i < botCount; i++) {
            addBot(lobby, POKER_BOT_STYLES[(styleOffset + i) % POKER_BOT_STYLES.length], (i - 2) * 0.03, botNames[i]);
        }
        lobbies.set(lobby.id, lobby);
        userLobby.set(userId, lobby.id);
        if (botCount > 0) {
            lobby.solo = true;
            lobby.casinoPayoutMultiplier = casinoPayoutMultiplier;
            startHand(lobby);
        }
        await persist();
        response.json({ lobby: view(lobby, userId, response.locals.casinoView), balance });
    } finally {
        busyUsers.delete(userId);
    }
});

lobbiesRouter.post("/:id/join", async (request, response) => {
    const userId: string = response.locals.userId;
    const lobby = lobbies.get(String(request.params.id));
    if (!lobby) {
        response.status(404).json({ error: "Lobby not found" });
        return;
    }
    if (userLobby.has(userId) || busyUsers.has(userId)) {
        response.status(400).json({ error: "You are already in a lobby" });
        return;
    }
    const open = () =>
        lobbies.get(lobby.id) === lobby &&
        summary(lobby).joinable &&
        !lobby.members.some((member) => member.id === userId);
    if (!open()) {
        response.status(400).json({ error: "This lobby can't be joined right now" });
        return;
    }

    busyUsers.add(userId);
    try {
        const cost = entryCost(lobby);
        const name = await playerName(userId);
        const balance = await chargeEntry(userId, lobby.id, cost);
        if (balance === null) {
            response.status(400).json({ error: "Insufficient balance" });
            return;
        }
        if (!open()) {
            await refundEntry(userId, lobby.id, cost);
            response.status(400).json({ error: "This lobby can't be joined right now" });
            return;
        }
        const member = newMember(userId, name);
        member.username = response.locals.username;
        if (lobby.game === "poker") {
            member.chips = cost;
            member.invested = cost;
        }
        lobby.members.push(member);
        userLobby.set(userId, lobby.id);
        await persist();
        response.json({ lobby: view(lobby, userId, response.locals.casinoView), balance });
    } finally {
        busyUsers.delete(userId);
    }
});

function memberLobby(
    request: { params: { id?: string | string[] } },
    userId: string,
): { lobby: Lobby; member: Member } | null {
    const lobby = lobbies.get(String(request.params.id));
    const member = lobby?.members.find((m) => m.id === userId);
    return lobby && member ? { lobby, member } : null;
}

lobbiesRouter.get("/:id", (request, response) => {
    const userId: string = response.locals.userId;
    const found = memberLobby(request, userId);
    if (!found) {
        response.status(404).json({ error: "Lobby not found" });
        return;
    }
    found.member.lastSeen = Date.now();
    response.json({ lobby: view(found.lobby, userId, response.locals.casinoView) });
});

lobbiesRouter.post("/:id/leave", (request, response) => {
    const userId: string = response.locals.userId;
    const found = memberLobby(request, userId);
    if (!found) {
        response.json({ ok: true });
        return;
    }
    leaveLobby(found.lobby, found.member);
    response.json({ ok: true });
});

lobbiesRouter.post("/:id/start", (request, response) => {
    const userId: string = response.locals.userId;
    const found = memberLobby(request, userId);
    if (!found) {
        response.status(404).json({ error: "Lobby not found" });
        return;
    }
    const { lobby } = found;
    if (lobby.hostId !== userId) {
        response.status(403).json({ error: "Only the host can start the game" });
        return;
    }
    if (lobby.status !== "waiting") {
        response.status(400).json({ error: "The game has already started" });
        return;
    }
    const minimum = lobby.game === "bills" ? BILLS_MIN_PLAYERS : POKER_MIN_PLAYERS;
    if (lobby.members.length < minimum) {
        response.status(400).json({ error: `Need at least ${minimum} players` });
        return;
    }
    if (lobby.game === "bills") {
        startBills(lobby);
    } else {
        startHand(lobby);
    }
    response.json({ lobby: view(lobby, userId, response.locals.casinoView) });
});

lobbiesRouter.post("/:id/action", (request, response) => {
    const userId: string = response.locals.userId;
    const found = memberLobby(request, userId);
    if (!found) {
        response.status(404).json({ error: "Lobby not found" });
        return;
    }
    const { lobby, member } = found;
    const { action, to }: Record<string, unknown> = request.body ?? {};
    found.member.lastSeen = Date.now();

    if (lobby.game === "bills") {
        if (
            action !== "roll" ||
            lobby.status !== "playing" ||
            lobby.members[lobby.bills.turn] !== member
        ) {
            response.status(400).json({ error: "It isn't your turn" });
            return;
        }
        member.auto = false;
        billsRoll(lobby);
    } else {
        if (!lobby.poker.active || lobby.members[lobby.poker.turn] !== member) {
            response.status(400).json({ error: "It isn't your turn" });
            return;
        }
        const error = pokerAct(lobby, member, String(action), to);
        if (error) {
            response.status(400).json({ error });
            return;
        }
    }
    response.json({ lobby: view(lobby, userId, response.locals.casinoView) });
});

export default lobbiesRouter;
