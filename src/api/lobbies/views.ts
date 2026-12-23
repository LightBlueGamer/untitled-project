import { currentHandName, estimatePokerEquity, showdownWinners } from "../../game/casino/pokerHands.js";
import { billsStake, entryCost, isBot, type Lobby, type PokerState } from "./model.js";

export function summary(lobby: Lobby) {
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

export function view(lobby: Lobby, userId: string, casinoView: boolean) {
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
