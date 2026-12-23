import { randomInt } from "node:crypto";
import { Router } from "express";
import { getPool } from "../../core/database.js";
import Player from "../../classes/Player.js";
import { recordBets } from "./shared.js";

const PLINKO_MIN_ROWS = 8;
const PLINKO_MAX_ROWS = 16;
const PLINKO_MAX_BALLS = 50;
const PLINKO_TARGET_RETURN = 1.0;

// max is the payout of the outermost slots; exponent controls how steeply payouts grow towards the edges.
const PLINKO_RISKS = {
    low: { max: 5, exponent: 6 },
    medium: { max: 10, exponent: 5 },
    high: { max: 20, exponent: 4 },
} as const;

type PlinkoRisk = keyof typeof PLINKO_RISKS;

function isRisk(value: unknown): value is PlinkoRisk {
    return typeof value === "string" && value in PLINKO_RISKS;
}

function isRows(value: unknown): value is number {
    return (
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= PLINKO_MIN_ROWS &&
        value <= PLINKO_MAX_ROWS
    );
}

function binomial(rows: number, slot: number): number {
    let result = 1;
    for (let i = 1; i <= slot; i++) {
        result = (result * (rows - slot + i)) / i;
    }
    return result;
}

// Scales the payouts so the expected return is the target, then rounds down so the house edge never shrinks.
export function plinkoMultipliers(rows: number, risk: PlinkoRisk, casinoPayoutMultiplier = 1): number[] {
    const { exponent } = PLINKO_RISKS[risk];
    // The top payout grows linearly from 25% of the risk's max at the fewest rows to 100% at the most rows.
    const rowFactor =
        0.25 +
        (0.75 * (rows - PLINKO_MIN_ROWS)) / (PLINKO_MAX_ROWS - PLINKO_MIN_ROWS);
    const max = PLINKO_RISKS[risk].max * rowFactor;
    const centre = rows / 2;
    const shape = Array.from({ length: rows + 1 }, (_, slot) =>
        Math.pow(Math.abs(slot - centre) / centre, exponent),
    );
    const total = 2 ** rows;
    const expectedShape = shape.reduce(
        (sum, value, slot) => sum + (value * binomial(rows, slot)) / total,
        0,
    );
    // Solve floor + scale = max and floor + scale * expectedShape = target return.
    const scale = (max - PLINKO_TARGET_RETURN) / (1 - expectedShape);
    const floor = max - scale;

    return shape.map((value) => {
        const baseMultiplier = floor + scale * value;
        const adjustedMultiplier = baseMultiplier > 1
            ? 1 + (baseMultiplier - 1) * casinoPayoutMultiplier
            : baseMultiplier;
        return Math.floor(adjustedMultiplier * 100) / 100;
    });
}

const router = Router();

router.get("/plinko", async (request, response) => {
    const rows = Number(request.query.rows);
    const risk = request.query.risk;
    if (!isRows(rows) || !isRisk(risk)) {
        response.status(400).json({ error: "Invalid rows or risk" });
        return;
    }

    const player = await Player.findById(response.locals.userId);
    if (!player) {
        response.status(404).json({ error: "Player not found" });
        return;
    }

    response.json({
        rows,
        risk,
        casinoPayoutMultiplier: player.casinoPayoutMultiplier,
        multipliers: plinkoMultipliers(rows, risk, player.casinoPayoutMultiplier),
    });
});

router.post("/plinko", async (request, response) => {
    const { bet, balls, rows, risk }: Record<string, unknown> =
        request.body ?? {};
    if (typeof bet !== "number" || !Number.isSafeInteger(bet) || bet < 1) {
        response.status(400).json({ error: "Bet must be a whole number of at least 1" });
        return;
    }
    if (
        typeof balls !== "number" ||
        !Number.isInteger(balls) ||
        balls < 1 ||
        balls > PLINKO_MAX_BALLS
    ) {
        response
            .status(400)
            .json({ error: `Balls must be between 1 and ${PLINKO_MAX_BALLS}` });
        return;
    }
    if (!isRows(rows) || !isRisk(risk)) {
        response.status(400).json({ error: "Invalid rows or risk" });
        return;
    }

    const totalBet = bet * balls;
    if (!Number.isSafeInteger(totalBet)) {
        response.status(400).json({ error: "Total bet is too large" });
        return;
    }

    const userId: string = response.locals.userId;
    const player = await Player.findById(userId);
    if (!player) {
        response.status(404).json({ error: "Player not found" });
        return;
    }
    const casinoPayoutMultiplier = player.casinoPayoutMultiplier;
    const multipliers = plinkoMultipliers(rows, risk, casinoPayoutMultiplier);
    if (!Number.isSafeInteger(Math.floor(totalBet * Math.max(...multipliers)))) {
        response.status(400).json({ error: "Potential payout is too large" });
        return;
    }
    const drops = Array.from({ length: balls }, () => {
        const path = Array.from({ length: rows }, () => randomInt(2));
        const slot = path.reduce<number>((sum, step) => sum + step, 0);
        const multiplier = multipliers[slot];
        return { path, slot, multiplier, payout: Math.floor(bet * multiplier) };
    });
    const totalPayout = drops.reduce((sum, drop) => sum + drop.payout, 0);
    const delta = totalPayout - totalBet;

    // One conditional update keeps the balance check and change atomic.
    const result = await getPool().query<{ balance: string }>(
        `UPDATE players
         SET data = jsonb_set(
             data,
             '{balance}',
             to_jsonb((data->>'balance')::numeric + $2::numeric)
         )
         WHERE id = $1 AND (data->>'balance')::numeric >= $3::numeric
         RETURNING data->>'balance' AS balance`,
        [userId, delta, totalBet],
    );

    if (result.rowCount === 0) {
        const exists = await Player.exists(userId);
        response
            .status(exists ? 400 : 404)
            .json({ error: exists ? "Insufficient balance" : "Player not found" });
        return;
    }

    await Player.invalidate(userId);
    await recordBets(
        userId,
        "plinko",
        drops.map((drop) => ({ bet, payout: drop.payout })),
        response.locals.username,
    );

    response.json({
        drops,
        multipliers,
        casinoPayoutMultiplier,
        totalBet,
        totalPayout,
        balance: Number(result.rows[0].balance),
    });
});

export default router;
