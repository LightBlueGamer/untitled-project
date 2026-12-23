import { Pool } from "pg";
import { createClient, RedisClientType } from "redis";
import "dotenv/config";
import type { Data } from "../classes/Player.js";
import { initializeCompanionStorage } from "../game/companions/companionStorage.js";
import { initializeItemStorage } from "../game/items/itemStorage.js";
import { initializeRecipeNotifications } from "../game/items/recipePins.js";
import { initializeAuctionStorage } from "../game/economy/auctionStorage.js";
import { initializeBotShop } from "../game/economy/botShop.js";
import { initializeHouseLearns } from "../game/casino/houseLearnsStorage.js";
import { initializeCompanionBattles } from "../game/companions/companionBattleStorage.js";
import { initializeCompanionDuels } from "../game/companions/companionDuelStorage.js";
import { initializeCompanionInstances } from "../game/companions/companionInstances.js";
import { initializeVoteStorage } from "../game/players/voteStorage.js";
import { initializeTradeStorage } from "../game/economy/tradeStorage.js";
import { initializeBaseStorage } from "../game/base/baseStorage.js";
import { initializeRobStorage } from "../game/economy/robStorage.js";
import { initializeAssetHighlightIndexes, initializeAssetHighlights } from "../game/players/assetHighlights.js";
import { initializeNotifications } from "../game/players/notifications.js";
import { initializeCompanionCatalog } from "../game/companions/companionCatalog.js";
import { initializeBetaTesters } from "../game/players/betaTesters.js";
import { ADVISORY_LOCKS } from "./advisoryLocks.js";

const databaseUrl = process.env.POSTGRES_URL;
const redisUrl = process.env.REDIS_URL;

if (!databaseUrl) {
    throw new Error("POSTGRES_URL is not configured");
}

if (!redisUrl) {
    throw new Error("REDIS_URL is not configured");
}

export const pool = new Pool({
    connectionString: databaseUrl,
    ssl:
        process.env.NODE_ENV === "production"
            ? true
            : false,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 2_000,
});

export async function initDatabase(): Promise<void> {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.databaseSetup]);
        await client.query(`
        CREATE TABLE IF NOT EXISTS players (
            id TEXT PRIMARY KEY,
            data JSONB NOT NULL DEFAULT '{}'::jsonb
        )
    `);
        await client.query(`
        CREATE TABLE IF NOT EXISTS casino_bets (
            id BIGSERIAL PRIMARY KEY,
            user_id TEXT NOT NULL,
            game TEXT NOT NULL,
            bet BIGINT NOT NULL,
            payout BIGINT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
    `);
        await client.query(
        `CREATE INDEX IF NOT EXISTS casino_bets_user_idx ON casino_bets (user_id)`,
    );
        await client.query(`
        CREATE TABLE IF NOT EXISTS casino_lobbies (
            id TEXT PRIMARY KEY,
            data JSONB NOT NULL
        )
    `);
        await client.query(`
        CREATE TABLE IF NOT EXISTS casino_lobby_escrow (
            lobby_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            amount NUMERIC NOT NULL CHECK (amount > 0),
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (lobby_id, user_id)
        )
    `);
        await client.query(`
        CREATE TABLE IF NOT EXISTS debug_settings (
            topic TEXT NOT NULL,
            scope TEXT NOT NULL,
            PRIMARY KEY (topic, scope)
        )
    `);
        await client.query(`
        CREATE TABLE IF NOT EXISTS user_preferences (
            user_id TEXT PRIMARY KEY,
            detailed_overview BOOLEAN NOT NULL DEFAULT false
        )
    `);
        await client.query(`
        CREATE TABLE IF NOT EXISTS profile_card_art (
            user_id TEXT PRIMARY KEY,
            approved_image BYTEA,
            pending_image BYTEA,
            pending_id UUID,
            submitted_at TIMESTAMPTZ,
            status TEXT NOT NULL DEFAULT 'none'
        )
    `);
        await client.query(`
        CREATE TABLE IF NOT EXISTS guild_level_settings (
            guild_id TEXT PRIMARY KEY,
            enabled BOOLEAN NOT NULL DEFAULT false,
            channel_id TEXT,
            level_formula TEXT NOT NULL,
            message_formula TEXT NOT NULL
        )
    `);
        await client.query(`
        CREATE TABLE IF NOT EXISTS guild_level_players (
            guild_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            level INTEGER NOT NULL DEFAULT 1,
            prestige INTEGER NOT NULL DEFAULT 0,
            experience BIGINT NOT NULL DEFAULT 0,
            last_awarded_at TIMESTAMPTZ,
            PRIMARY KEY (guild_id, user_id)
        )
    `);
        await client.query(`
        CREATE TABLE IF NOT EXISTS guild_level_rewards (
            id BIGSERIAL PRIMARY KEY,
            guild_id TEXT NOT NULL,
            prestige INTEGER,
            level INTEGER,
            role_id TEXT NOT NULL,
            CHECK (prestige IS NOT NULL OR level IS NOT NULL)
        )
    `);
        await client.query(`
        CREATE TABLE IF NOT EXISTS guild_level_role_queue (
            reward_id BIGINT NOT NULL REFERENCES guild_level_rewards(id) ON DELETE CASCADE,
            user_id TEXT NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            next_attempt TIMESTAMPTZ NOT NULL DEFAULT now(),
            last_error TEXT,
            PRIMARY KEY (reward_id, user_id)
        )
    `);
        await client.query(`
            INSERT INTO debug_settings (topic, scope)
            SELECT DISTINCT topic, 'global' FROM debug_settings WHERE scope <> 'global'
            ON CONFLICT DO NOTHING
        `);
        await client.query("DELETE FROM debug_settings WHERE scope <> 'global'");
        await initializeNotifications(client);
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
    await initializeAssetHighlights();
    await initializeBetaTesters();
    await initializeCompanionCatalog();
    await initializeCompanionStorage();
    await initializeCompanionBattles();
    await initializeCompanionDuels();
    await initializeItemStorage();
    await initializeRecipeNotifications();
    await initializeAuctionStorage();
    await initializeCompanionInstances();
    await initializeBaseStorage();
    await initializeRobStorage();
    await initializeTradeStorage();
    await initializeBotShop();
    await initializeHouseLearns();
    await initializeVoteStorage();
    await initializeAssetHighlightIndexes();
}

export const redisClient: RedisClientType = createClient({
    url: redisUrl,
});

let redisInitialized = false;

pool.on("error", (error) => {
    console.error("PostgreSQL pool error:", error);
});

redisClient.on("error", (error) => {
    console.error("Redis error:", error);
});

export async function initRedis(): Promise<RedisClientType> {
    if (!redisClient.isOpen) {
        await redisClient.connect();
        redisInitialized = true;
        console.log("✅ Redis connected");
    }

    return redisClient;
}

export async function testConnections(): Promise<void> {
    try {
        const dbClient = await pool.connect();

        try {
            await dbClient.query("SELECT 1");
        } finally {
            dbClient.release();
        }

        if (!redisClient.isOpen) {
            await initRedis();
        }

        await redisClient.ping();

        console.log("✅ Database connections healthy");
    } catch (error) {
        console.error("❌ Database connection failed:", error);
        process.exit(1);
    }
}

export async function disconnect(): Promise<void> {
    if (redisClient.isOpen) {
        await redisClient.quit();
        redisInitialized = false;
    }

    await pool.end();
}

export function getCache(): RedisClientType {
    if (!redisInitialized || !redisClient.isOpen) {
        throw new Error("Redis is not initialized");
    }

    return redisClient;
}

export function getPool(): Pool {
    return pool;
}

export async function getTopPlayers(
    category: "level" | "wealth",
    page = 1
): Promise<{
    players: { id: string; data: Partial<Data> }[];
    totalCount: number;
}> {
    const playersPerPage = 10;
    const safePage = Math.max(1, page);
    const offset = (safePage - 1) * playersPerPage;

    const db = getPool();
    const dbClient = await db.connect();

    try {
        const orderByClause =
            category === "level"
                ? `
                    (data->>'prestige')::numeric DESC NULLS LAST,
                    (data->>'level')::numeric DESC NULLS LAST,
                    (data->>'experience')::numeric DESC NULLS LAST
                  `
                : `
                    (data->>'balance')::numeric DESC NULLS LAST
                  `;

        const result = await dbClient.query(
            `
            SELECT id, data
            FROM players
            ORDER BY ${orderByClause}
            LIMIT $1 OFFSET $2
            `,
            [playersPerPage, offset]
        );

        const totalResult = await dbClient.query<{ total: string }>(
            "SELECT COUNT(*) AS total FROM players"
        );

        return {
            players: result.rows.map((row) => ({
                id: row.id,
                data: row.data as Partial<Data>,
            })),
            totalCount: Number(totalResult.rows[0].total),
        };
    } finally {
        dbClient.release();
    }
}