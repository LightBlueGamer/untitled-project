import { randomBytes, randomInt } from "node:crypto";
import { profileNameEvents } from "../../web/profileNameEvents.js";
import type { PokerBotStyle } from "../../game/casino/pokerBot.js";
import type { Observation } from "../../game/casino/houseLearnsLearning.js";

type LobbyGame = "bills" | "poker";
export type Face = "circle" | "star" | "left" | "right";
type Card = { rank: string; suit: string };

export const FACES: Face[] = ["circle", "star", "left", "right"];
const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
const SUITS = ["♠", "♥", "♦", "♣"];

export const BILLS_PER_PLAYER = 3;
export const BILLS_MIN_PLAYERS = 2;
export const BILLS_MAX_PLAYERS = 8;
export const BILLS_TURN_MS = 20_000;
export const BILLS_AUTO_MS = 1_200;

export const POKER_MIN_PLAYERS = 2;
export const POKER_MAX_PLAYERS = 6;
export const POKER_MIN_BUY_IN = 20;
export const POKER_TURN_MS = 45_000;
export const POKER_NEXT_HAND_MS = 7_000;

export const ABSENT_MS = 3 * 60_000;
export const FINISHED_TTL_MS = 5 * 60_000;
export const MAX_LOBBIES = 200;

export interface Member {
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

export interface PokerActionSound {
    seq: number;
    move: "blind" | "fold" | "check" | "call" | "raise";
    allIn: boolean;
}

export interface PokerState {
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

export interface Lobby {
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

export const lobbies = new Map<string, Lobby>();
export const userLobby = new Map<string, string>();

profileNameEvents.on("changed", (userId, name) => {
    for (const lobby of lobbies.values()) {
        const member = lobby.members.find(item => item.id === userId);
        if (member) member.name = name;
        if (lobby.bills.lastRoll?.id === userId) lobby.bills.lastRoll.name = name;
    }
});

export function newMember(id: string, name: string): Member {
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

export const isBot = (id: string) => id.startsWith("bot:");

const BOT_NAMES = [
    "Ace", "Blaze", "Clover", "Dusty", "Echo", "Fable", "Ginger", "Hawk",
    "Indigo", "Jinx", "Kismet", "Lucky", "Maverick", "Nova", "Onyx", "Piper",
];

export function addBot(lobby: Lobby, style: PokerBotStyle, temperament: number, playerName?: string): void {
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

export const billsStake = (lobby: Lobby) => lobby.bet * BILLS_PER_PLAYER;
export const entryCost = (lobby: Lobby) =>
    lobby.game === "bills" ? billsStake(lobby) : lobby.bet;

export function newDeck(): Card[] {
    const deck = RANKS.flatMap((rank) => SUITS.map((suit) => ({ rank, suit })));
    for (let i = deck.length - 1; i > 0; i--) {
        const j = randomInt(i + 1);
        [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    return deck;
}

export function newLobby(game: LobbyGame, host: Member, bet: number, maxPlayers: number): Lobby {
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

export function deleteLobby(lobby: Lobby): void {
    lobbies.delete(lobby.id);
    for (const member of lobby.members) {
        if (userLobby.get(member.id) === lobby.id) {
            userLobby.delete(member.id);
        }
    }
}

export function reassignHost(lobby: Lobby): void {
    const next = lobby.members.find(
        (member) => !member.left && !member.leaving && !isBot(member.id),
    );
    if (next) {
        lobby.hostId = next.id;
    }
}
