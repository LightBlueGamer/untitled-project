import { randomInt } from "node:crypto";
import Player from "../../classes/Player.js";
import { getPool } from "../../core/database.js";
import { ADVISORY_LOCKS } from "../../core/advisoryLocks.js";

type RobResult =
    | { status: "success"; amount: number }
    | { status: "failed" }
    | { status: "robber-cooldown" | "target-protected"; remainingMs: number }
    | { status: "self" | "missing-player" | "empty-target" | "wallet-full" };

export async function initializeRobStorage(): Promise<void> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.robSetup]);
        await client.query(`
            CREATE TABLE IF NOT EXISTS robbery_cooldowns (
                player_id TEXT PRIMARY KEY REFERENCES players(id),
                robber_until TIMESTAMPTZ,
                protected_until TIMESTAMPTZ
            )
        `);
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}

function validateBalances(robberBalance: number, targetBalance: number): void {
    if (!Number.isSafeInteger(robberBalance) || !Number.isSafeInteger(targetBalance)
        || robberBalance < 0 || targetBalance < 0) throw new Error("Invalid wallet balance.");
}

export function robberyAmount(robberBalance: number, targetBalance: number, shareBasisPoints: number): number {
    validateBalances(robberBalance, targetBalance);
    if (!Number.isInteger(shareBasisPoints) || shareBasisPoints < 1000 || shareBasisPoints > 5000) {
        throw new Error("Invalid robbery share.");
    }
    if (!targetBalance) return 0;
    const smaller = BigInt(Math.min(robberBalance, targetBalance));
    const larger = BigInt(Math.max(robberBalance, targetBalance));
    const amount = BigInt(targetBalance) * (100n * larger + 2400n * smaller) * BigInt(shareBasisPoints)
        / (10000n * larger * 10000n);
    return Number(amount > 0n ? amount : 1n);
}

export async function robPlayer(
    robber: string,
    target: string,
    succeeds: () => boolean = () => randomInt(4) < 3,
    randomShare: () => number = () => randomInt(1000, 5001),
): Promise<RobResult> {
    if (robber === target) return { status: "self" };
    const client = await getPool().connect();
    let result: RobResult;
    try {
        await client.query("BEGIN");
        const players = await client.query<{ id: string; balance: string }>(
            `SELECT id, COALESCE(data->>'balance', '0') AS balance
             FROM players WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE`, [[robber, target]],
        );
        if (players.rows.length !== 2) {
            result = { status: "missing-player" };
        } else {
            const balances = new Map(players.rows.map(row => [row.id, Number(row.balance)]));
            const robberBalance = balances.get(robber);
            const targetBalance = balances.get(target);
            if (robberBalance === undefined || targetBalance === undefined) throw new Error("Robbery player rows are inconsistent.");
            validateBalances(robberBalance, targetBalance);
            const cooldowns = await client.query<{ id: string; robber_ms: number; protected_ms: number }>(
                `SELECT player_id AS id,
                    GREATEST(0, CEIL(EXTRACT(EPOCH FROM (robber_until - clock_timestamp())) * 1000))::float8 AS robber_ms,
                    GREATEST(0, CEIL(EXTRACT(EPOCH FROM (protected_until - clock_timestamp())) * 1000))::float8 AS protected_ms
                 FROM robbery_cooldowns WHERE player_id=ANY($1::text[])`, [[robber, target]],
            );
            const robberCooldown = cooldowns.rows.find(row => row.id === robber)?.robber_ms ?? 0;
            const targetProtection = cooldowns.rows.find(row => row.id === target)?.protected_ms ?? 0;
            if (robberCooldown > 0) result = { status: "robber-cooldown", remainingMs: robberCooldown };
            else if (targetProtection > 0) result = { status: "target-protected", remainingMs: targetProtection };
            else if (!targetBalance) result = { status: "empty-target" };
            else {
                const amount = robberyAmount(robberBalance, targetBalance, randomShare());
                if (robberBalance > Number.MAX_SAFE_INTEGER - amount) result = { status: "wallet-full" };
                else {
                    await client.query(
                        `INSERT INTO robbery_cooldowns (player_id, robber_until)
                         VALUES ($1, clock_timestamp() + interval '1 hour')
                         ON CONFLICT (player_id) DO UPDATE SET robber_until=EXCLUDED.robber_until`, [robber],
                    );
                    if (!succeeds()) result = { status: "failed" };
                    else {
                        await client.query(
                            `UPDATE players SET data=jsonb_set(data, '{balance}', to_jsonb(
                                CASE WHEN id=$1 THEN $3::numeric ELSE $4::numeric END))
                             WHERE id=ANY($2::text[])`,
                            [robber, [robber, target], robberBalance + amount, targetBalance - amount],
                        );
                        await client.query(
                            `INSERT INTO robbery_cooldowns (player_id, protected_until)
                             VALUES ($1, clock_timestamp() + interval '1 hour')
                             ON CONFLICT (player_id) DO UPDATE SET protected_until=EXCLUDED.protected_until`, [target],
                        );
                        result = { status: "success", amount };
                    }
                }
            }
        }
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
    if (result.status === "success") {
        for (const id of [robber, target]) {
            try { await Player.invalidate(id); }
            catch (error) { console.error("Failed to invalidate player cache after robbery:", error); }
        }
    }
    return result;
}
