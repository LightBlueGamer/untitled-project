import { randomInt } from "node:crypto";
import { Router } from "express";
import { getPool } from "../../core/database.js";
import Player from "../../classes/Player.js";
import { applyHousePayoutBonus, recordBets } from "./shared.js";

const router = Router();

// Pass the Bills: a circle of players each put down BILLS_PER_PLAYER bills and pass them around with dice.

const BILLS_PER_PLAYER = 3;
const BILLS_MIN_PLAYERS = 3;
const BILLS_MAX_PLAYERS = 8;
// Indexed by players - BILLS_MIN_PLAYERS: 3 players (2 opponents) up to 8.
const BILLS_MULTIPLIERS = [1, 1.25, 1.5, 1.75, 2, 4];
const BILLS_MAX_TURNS = 2000;
const BILLS_FACES = ["circle", "star", "left", "right"] as const;

type BillsFace = (typeof BILLS_FACES)[number];

interface BillsTurn {
    seat: number;
    dice: BillsFace[];
    bills: number[];
    center: number;
}

function simulateBills(players: number) {
    const bills = Array<number>(players).fill(BILLS_PER_PLAYER);
    let center = 0;
    let inPlay = players * BILLS_PER_PLAYER;
    let seat = randomInt(players);
    const turns: BillsTurn[] = [];
    const roll = (): BillsFace => BILLS_FACES[randomInt(BILLS_FACES.length)];

    // Seat 0 is the player. Everyone with bills rolls up to 3 dice, one per bill.
    while (inPlay > 1 && turns.length < BILLS_MAX_TURNS) {
        const count = Math.min(BILLS_PER_PLAYER, bills[seat]);
        if (count > 0) {
            const dice: BillsFace[] = [];
            for (let i = 0; i < count && inPlay > 1; i++) {
                const face = roll();
                dice.push(face);
                if (face === "left" || face === "right") {
                    const target =
                        (seat + (face === "left" ? 1 : players - 1)) % players;
                    bills[seat]--;
                    bills[target]++;
                } else if (face === "star") {
                    bills[seat]--;
                    center++;
                    inPlay--;
                }
            }
            turns.push({ seat, dice, bills: [...bills], center });
        }
        seat = (seat + 1) % players;
    }

    // The holder of the last bill must roll a circle. Left/right passes it on, a star is a re-roll.
    let holder = bills.findIndex((count) => count > 0);
    const finale: { seat: number; face: BillsFace }[] = [];
    let winner = -1;
    while (winner < 0) {
        const face = finale.length >= BILLS_MAX_TURNS ? "circle" : roll();
        finale.push({ seat: holder, face });
        if (face === "circle") {
            winner = holder;
        } else if (face === "left") {
            holder = (holder + 1) % players;
        } else if (face === "right") {
            holder = (holder + players - 1) % players;
        }
    }

    return { turns, finale, winner, startBills: BILLS_PER_PLAYER };
}

router.post("/bills", async (request, response) => {
    const { bet, players }: Record<string, unknown> = request.body ?? {};
    if (typeof bet !== "number" || !Number.isSafeInteger(bet) || bet < 1) {
        response.status(400).json({ error: "Bet must be a whole number of at least 1" });
        return;
    }
    if (
        typeof players !== "number" ||
        !Number.isInteger(players) ||
        players < BILLS_MIN_PLAYERS ||
        players > BILLS_MAX_PLAYERS
    ) {
        response.status(400).json({
            error: `Players must be between ${BILLS_MIN_PLAYERS} and ${BILLS_MAX_PLAYERS}`,
        });
        return;
    }

    const stake = bet * BILLS_PER_PLAYER;
    const pot = stake * players;
    const multiplier = BILLS_MULTIPLIERS[players - BILLS_MIN_PLAYERS];
    const winnings = Math.floor(pot * multiplier);
    if (!Number.isSafeInteger(winnings)) {
        response.status(400).json({ error: "Bet is too large" });
        return;
    }

    const userId: string = response.locals.userId;
    const player = await Player.findById(userId);
    if (!player) {
        response.status(404).json({ error: "Player not found" });
        return;
    }
    if (!Number.isSafeInteger(applyHousePayoutBonus(
        winnings,
        stake,
        player.casinoPayoutMultiplier,
    ))) {
        response.status(400).json({ error: "Potential payout is too large" });
        return;
    }

    const game = simulateBills(players);
    const payout = game.winner === 0
        ? applyHousePayoutBonus(winnings, stake, player.casinoPayoutMultiplier)
        : 0;

    const nameRows = await getPool().query<{ name: string }>(
        `SELECT data->>'name' AS name
         FROM players
         WHERE id <> $1 AND COALESCE(data->>'name', '') <> ''
         ORDER BY random()
         LIMIT $2`,
        [userId, players - 1],
    );
    const names = ["You", ...nameRows.rows.map((row) => row.name)];
    while (names.length < players) {
        names.push(`Player ${names.length + 1}`);
    }

    const result = await getPool().query<{ balance: string }>(
        `UPDATE players
         SET data = jsonb_set(
             data,
             '{balance}',
             to_jsonb((data->>'balance')::numeric + $2::numeric)
         )
         WHERE id = $1 AND (data->>'balance')::numeric >= $3::numeric
         RETURNING data->>'balance' AS balance`,
        [userId, payout - stake, stake],
    );

    if (result.rowCount === 0) {
        const exists = await Player.exists(userId);
        response
            .status(exists ? 400 : 404)
            .json({ error: exists ? "Insufficient balance" : "Player not found" });
        return;
    }

    await Player.invalidate(userId);
    await recordBets(userId, "bills", [{ bet: stake, payout }], response.locals.username);

    response.json({
        ...game,
        names,
        players,
        stake,
        pot,
        multiplier,
        casinoPayoutMultiplier: player.casinoPayoutMultiplier,
        payout,
        balance: Number(result.rows[0].balance),
    });
});

export default router;
