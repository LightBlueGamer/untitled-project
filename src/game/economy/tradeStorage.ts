import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import Player from "../../classes/Player.js";
import { getPool } from "../../core/database.js";
import { backpacks, items, ItemCategory } from "../../resources/items.js";
import { getCompanion } from "../../resources/companions.js";
import { canRemoveCompanionCopies } from "../companions/teamStorage.js";
import { companionInstanceColumns, companionInstanceFromRow, type InstanceRow } from "../companions/companionInstances.js";
import { auctionInventory, toolEquipped } from "./auctionStorage.js";
import { voteCrateRarityBonus } from "../../resources/votes.js";
import { recordAssetAcquisition } from "../players/assetHighlights.js";
import { dealProblem } from "../players/accountDeletion.js";
import { ADVISORY_LOCKS } from "../../core/advisoryLocks.js";

export class TradeError extends Error {
    constructor(message: string, public readonly status = 400) { super(message); }
}

type TradeStatus = "invited" | "active" | "completed" | "cancelled" | "expired";
type TradeRow = {
    id: string; inviter: string; invitee: string; status: TradeStatus; revision: number;
    ready_a: boolean; ready_b: boolean; confirm_a: boolean; confirm_b: boolean; expires_at: Date; expired?: boolean;
};
type TradeAsset = {
    id: string; trade_id: string; owner_id: string; recipient_id: string | null;
    kind: "item" | "companion" | "lootbox" | "boost" | "money";
    key: string; quantity: number; details: Record<string, unknown>; status: "offer" | "claim" | "delivered";
};

export async function initializeTradeStorage(): Promise<void> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.tradeSetup]);
        await client.query(`
            CREATE TABLE IF NOT EXISTS trades (
                id UUID PRIMARY KEY, inviter TEXT NOT NULL REFERENCES players(id),
                invitee TEXT NOT NULL REFERENCES players(id), status TEXT NOT NULL DEFAULT 'invited'
                    CHECK (status IN ('invited','active','completed','cancelled','expired')),
                revision INTEGER NOT NULL DEFAULT 0, ready_a BOOLEAN NOT NULL DEFAULT false,
                ready_b BOOLEAN NOT NULL DEFAULT false, confirm_a BOOLEAN NOT NULL DEFAULT false,
                confirm_b BOOLEAN NOT NULL DEFAULT false, expires_at TIMESTAMPTZ NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(), CHECK (inviter <> invitee)
            );
            CREATE INDEX IF NOT EXISTS trades_expiry_idx ON trades (expires_at) WHERE status IN ('invited','active');
            CREATE INDEX IF NOT EXISTS trades_active_inviter_idx ON trades (inviter) WHERE status='active';
            CREATE INDEX IF NOT EXISTS trades_active_invitee_idx ON trades (invitee) WHERE status='active';
            CREATE TABLE IF NOT EXISTS trade_discord_messages (
                message_id TEXT PRIMARY KEY, trade_id UUID NOT NULL REFERENCES trades(id),
                guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, last_revision INTEGER NOT NULL DEFAULT -1
            );
            CREATE INDEX IF NOT EXISTS trade_discord_messages_trade_idx ON trade_discord_messages (trade_id);
            CREATE TABLE IF NOT EXISTS trade_discord_notifications (
                trade_id UUID NOT NULL REFERENCES trades(id), user_id TEXT NOT NULL REFERENCES players(id),
                delivered_at TIMESTAMPTZ, next_attempt TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
                attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT,
                PRIMARY KEY (trade_id,user_id)
            );
            INSERT INTO trade_discord_notifications (trade_id,user_id)
                SELECT id,inviter FROM trades WHERE status='active'
                UNION ALL SELECT id,invitee FROM trades WHERE status='active'
                ON CONFLICT DO NOTHING;
            CREATE TABLE IF NOT EXISTS trade_assets (
                id BIGSERIAL PRIMARY KEY, trade_id UUID NOT NULL REFERENCES trades(id),
                owner_id TEXT NOT NULL REFERENCES players(id), recipient_id TEXT REFERENCES players(id),
                kind TEXT NOT NULL CHECK (kind IN ('item','companion','lootbox','boost','money')),
                key TEXT NOT NULL, quantity INTEGER NOT NULL CHECK (quantity > 0),
                details JSONB NOT NULL DEFAULT '{}'::jsonb,
                status TEXT NOT NULL DEFAULT 'offer' CHECK (status IN ('offer','claim','delivered')),
                CHECK ((status = 'offer' AND recipient_id IS NULL) OR (status <> 'offer' AND recipient_id IS NOT NULL))
            );
            CREATE INDEX IF NOT EXISTS trade_assets_trade_idx ON trade_assets (trade_id, status);
            CREATE INDEX IF NOT EXISTS trade_assets_claim_idx ON trade_assets (recipient_id) WHERE status='claim';
            ALTER TABLE companion_instances ADD COLUMN IF NOT EXISTS trade_asset_id BIGINT REFERENCES trade_assets(id);
            ALTER TABLE companion_instances ADD COLUMN IF NOT EXISTS base_player_id TEXT REFERENCES players(id);
            ALTER TABLE companion_instances DROP CONSTRAINT IF EXISTS companion_instances_check;
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='companion_instances'::regclass
                    AND conname='companion_instances_location_check'
                    AND pg_get_constraintdef(oid) NOT LIKE '%base_player_id%') THEN
                    ALTER TABLE companion_instances DROP CONSTRAINT companion_instances_location_check;
                END IF;
                IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='companion_instances'::regclass
                    AND conname='companion_instances_location_check') THEN
                    ALTER TABLE companion_instances ADD CONSTRAINT companion_instances_location_check
                        CHECK (num_nonnulls(player_id, auction_id, trade_asset_id, base_player_id) = 1);
                END IF;
            END $$;
            CREATE INDEX IF NOT EXISTS companion_instances_base_idx ON companion_instances (base_player_id, companion_key, id) WHERE base_player_id IS NOT NULL;
        `);
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}

async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const result = await work(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}

async function lockPlayers(client: PoolClient, ids: string[]): Promise<void> {
    const rows = await client.query("SELECT id FROM players WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE", [ids]);
    if (rows.rowCount !== new Set(ids).size) throw new TradeError("Player not found.", 404);
}

async function lockTrade(client: PoolClient, id: string, user: string): Promise<TradeRow> {
    const result = await client.query<TradeRow>("SELECT *,expires_at<=clock_timestamp() AS expired FROM trades WHERE id::text=$1 FOR UPDATE", [id]);
    const trade = result.rows[0];
    if (!trade || (trade.inviter !== user && trade.invitee !== user)) throw new TradeError("Trade not found.", 404);
    if ((trade.status === "active" || trade.status === "invited") && trade.expired) {
        throw new TradeError("Trade expired; its assets will be returned shortly.", 409);
    }
    return trade;
}

function assertActive(trade: TradeRow, revision: number): void {
    if (trade.status !== "active") throw new TradeError("Trade is not active.", 409);
    if (trade.revision !== revision) throw new TradeError("Trade changed. Refresh and review the offer.", 409);
}

async function changed(client: PoolClient, id: string): Promise<void> {
    await client.query(`UPDATE trades SET revision=revision+1,ready_a=false,ready_b=false,confirm_a=false,confirm_b=false,
        expires_at=clock_timestamp()+interval '1 hour' WHERE id=$1`, [id]);
}

async function invalidate(ids: string[]): Promise<void> {
    for (const id of new Set(ids)) {
        try { await Player.invalidate(id); }
        catch (error) { console.error("Failed to invalidate player cache after trade:", error); }
    }
}

async function assertCanTrade(client: PoolClient, user: string, other: string): Promise<void> {
    const problem = await dealProblem(client, user, other);
    if (problem) throw new TradeError(problem, 409);
}

export async function createTrade(inviter: string, invitee: string): Promise<string> {
    if (inviter === invitee) throw new TradeError("You cannot trade with yourself.");
    const id = randomUUID();
    await transaction(async client => {
        await lockPlayers(client, [inviter, invitee]);
        await assertCanTrade(client, inviter, invitee);
        await client.query(`INSERT INTO trades (id,inviter,invitee,expires_at)
            VALUES ($1,$2,$3,clock_timestamp()+interval '1 hour')`, [id, inviter, invitee]);
    });
    return id;
}

export async function listTrades(user: string) {
    const [trades, claims] = await Promise.all([
        getPool().query(`SELECT t.id::text,inviter,invitee,status,revision,expires_at,
                m.guild_id, m.channel_id, m.message_id,
                COALESCE(NULLIF(a.data->>'name',''),inviter) AS inviter_name,
                COALESCE(NULLIF(b.data->>'name',''),invitee) AS invitee_name
            FROM trades t JOIN players a ON a.id=t.inviter JOIN players b ON b.id=t.invitee
            LEFT JOIN LATERAL (SELECT guild_id,channel_id,message_id FROM trade_discord_messages
                WHERE trade_id=t.id ORDER BY message_id LIMIT 1) m ON true
            WHERE (inviter=$1 OR invitee=$1)
              AND status IN ('invited','active')
            ORDER BY created_at DESC`, [user]),
        getPool().query<TradeAsset>(`SELECT id::text,trade_id::text,owner_id,recipient_id,kind,key,quantity,details,status
            FROM trade_assets WHERE recipient_id=$1 AND status='claim' ORDER BY id`, [user]),
    ]);
    return { trades: trades.rows, claims: claims.rows };
}

export async function activeTradeId(user: string): Promise<string> {
    const result = await getPool().query<{ id: string }>(
        "SELECT id::text FROM trades WHERE status='active' AND (inviter=$1 OR invitee=$1) ORDER BY created_at", [user]);
    if (!result.rows.length) throw new TradeError("You have no active trade. Accept an invitation first.", 404);
    if (result.rows.length > 1) throw new TradeError("You have multiple existing active trades. Resolve them on the website before using this command.", 409);
    return result.rows[0].id;
}

export async function trackDiscordTradeMessage(id: string, guild: string, channel: string, message: string): Promise<void> {
    await getPool().query(`INSERT INTO trade_discord_messages (trade_id,guild_id,channel_id,message_id)
        VALUES ($1,$2,$3,$4) ON CONFLICT (message_id) DO NOTHING`, [id, guild, channel, message]);
}

export async function tradeInventory(user: string) {
    const [assets, crates] = await Promise.all([
        auctionInventory(user),
        getPool().query<{ id: string; streak: number }>(
            "SELECT 'vote-' || id::text AS id, streak FROM player_vote_crates WHERE player_id=$1 AND pending_reward IS NULL ORDER BY id", [user]),
    ]);
    return [...assets, ...crates.rows.map(crate => ({
        kind: "lootbox", key: crate.id, name: `Vote Crate · rarity ×${voteCrateRarityBonus(crate.streak)}`, quantity: 1,
    }))];
}

export async function getTrade(user: string, id: string) {
    return transaction(async client => {
        const trade = await lockTrade(client, id, user);
        const assets = await client.query<TradeAsset>(`SELECT id::text,trade_id::text,owner_id,recipient_id,kind,key,quantity,details,status
            FROM trade_assets WHERE trade_id=$1 AND status='offer' ORDER BY id`, [id]);
        return { ...trade, assets: assets.rows };
    });
}

export async function acceptTrade(user: string, id: string): Promise<void> {
    await transaction(async client => {
        const trade = await lockTrade(client, id, user);
        if (trade.status !== "invited" || trade.invitee !== user) throw new TradeError("Only the invited player can accept this invitation.", 409);
        await lockPlayers(client, [trade.inviter, trade.invitee]);
        await assertCanTrade(client, user, trade.inviter);
        const existing = await client.query(`SELECT 1 FROM trades WHERE status='active'
            AND (inviter=ANY($1::text[]) OR invitee=ANY($1::text[])) LIMIT 1`, [[trade.inviter, trade.invitee]]);
        if (existing.rowCount) throw new TradeError("One of the players already has an active trade.", 409);
        await client.query(`UPDATE trades SET status='active',revision=revision+1,expires_at=clock_timestamp()+interval '1 hour' WHERE id=$1`, [id]);
        await client.query(`INSERT INTO trade_discord_notifications (trade_id,user_id)
            VALUES ($1,$2),($1,$3) ON CONFLICT DO NOTHING`, [id, trade.inviter, trade.invitee]);
    });
}

type OfferInput = { kind: TradeAsset["kind"]; key: string; quantity: number };

export async function addTradeAsset(user: string, id: string, revision: number, input: OfferInput): Promise<void> {
    const { kind, key, quantity } = input;
    if (!["item", "companion", "lootbox", "boost", "money"].includes(kind) || typeof key !== "string"
        || key.length > 100 || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1_000_000_000)
        throw new TradeError("Invalid asset or quantity.");
    if (kind !== "item" && kind !== "money" && (quantity !== 1
        || !(kind === "lootbox" ? /^(?:vote-)?[1-9]\d*$/.test(key) : /^[1-9]\d*$/.test(key))))
        throw new TradeError("Select one valid asset.");
    await transaction(async client => {
        const trade = await lockTrade(client, id, user);
        assertActive(trade, revision);
        await lockPlayers(client, [user]);
        const count = await client.query<{ count: number }>("SELECT count(*)::int AS count FROM trade_assets WHERE trade_id=$1 AND owner_id=$2 AND status='offer'", [id, user]);
        if (count.rows[0].count >= 50) throw new TradeError("An offer can contain at most 50 entries.", 409);
        let details: Record<string, unknown> = {};
        let assetKey = key;
        if (kind === "money") {
            assetKey = "money";
            const result = await client.query(`UPDATE players SET data=jsonb_set(data,'{balance}',
                to_jsonb(COALESCE((data->>'balance')::numeric,0)-$2))
                WHERE id=$1 AND COALESCE((data->>'balance')::numeric,0)>=$2 RETURNING id`, [user, quantity]);
            if (!result.rowCount) throw new TradeError("Insufficient balance.", 409);
        } else if (kind === "item") {
            if (!Object.hasOwn(items, key) || items[key].category === ItemCategory.Backpack) throw new TradeError("This item cannot be traded.");
            const row = await client.query<{ quantity: number }>("SELECT quantity FROM player_items WHERE player_id=$1 AND item_key=$2 FOR UPDATE", [user, key]);
            if (!row.rows[0] || row.rows[0].quantity < quantity) throw new TradeError("Not enough items owned.", 409);
            if (row.rows[0].quantity === quantity) {
                if (await toolEquipped(client, user, key)) throw new TradeError("Unequip this tool before trading your last copy.", 409);
                await client.query("DELETE FROM player_items WHERE player_id=$1 AND item_key=$2", [user, key]);
            } else await client.query("UPDATE player_items SET quantity=quantity-$3 WHERE player_id=$1 AND item_key=$2", [user, key, quantity]);
            details = { name: items[key].name };
        } else if (kind === "companion") {
            const copy = await client.query<InstanceRow>(`SELECT ${companionInstanceColumns} FROM companion_instances i
                WHERE i.player_id=$1 AND i.id::text=$2 AND NOT EXISTS
                (SELECT 1 FROM companion_team_instances t WHERE t.instance_id=i.id) FOR UPDATE OF i`, [user, key]);
            const instance = copy.rows[0];
            if (!instance || !getCompanion(instance.key)) throw new TradeError("Companion not found or assigned to a team.", 409);
            assetKey = instance.key;
            const owned = await client.query<{ quantity: number }>("SELECT quantity FROM player_companions WHERE player_id=$1 AND companion_key=$2 FOR UPDATE", [user, assetKey]);
            if (!owned.rows[0] || !await canRemoveCompanionCopies(client, user, assetKey, owned.rows[0].quantity - 1))
                throw new TradeError("Companion cannot be removed from your team.", 409);
            if (owned.rows[0].quantity === 1) {
                await client.query("DELETE FROM player_companions WHERE player_id=$1 AND companion_key=$2", [user, assetKey]);
                const player = await Player.findById(user, client);
                if (!player) throw new TradeError("Player not found.", 404);
                const equipment = player.equippedCompanions.filter(entry => entry !== assetKey);
                await client.query(`UPDATE players SET data=jsonb_set(jsonb_set(data,'{equippedCompanions}',$2::jsonb),
                    '{equippedCompanion}',COALESCE($2::jsonb->0,'null'::jsonb)) WHERE id=$1`, [user, JSON.stringify(equipment)]);
            } else await client.query("UPDATE player_companions SET quantity=quantity-1 WHERE player_id=$1 AND companion_key=$2", [user, assetKey]);
            details = { name: getCompanion(assetKey)!.name, companion: companionInstanceFromRow(instance) };
        } else if (kind === "lootbox") {
            if (key.startsWith("vote-")) {
                const row = await client.query<{ streak: number }>(
                    "DELETE FROM player_vote_crates WHERE player_id=$1 AND id::text=$2 AND pending_reward IS NULL RETURNING streak", [user, key.slice(5)]);
                if (!row.rows[0]) throw new TradeError("Vote Crate not found or has a pending reward.", 409);
                details = { kind: "vote", streak: row.rows[0].streak, rarityMultiplier: voteCrateRarityBonus(row.rows[0].streak) };
            } else {
                const row = await client.query<{ rarity: string }>("DELETE FROM player_lootboxes WHERE player_id=$1 AND id::text=$2 AND pending_reward IS NULL RETURNING rarity", [user, key]);
                if (!row.rows[0]) throw new TradeError("Lootbox not found or has a pending reward.", 409);
                details = row.rows[0];
            }
        } else {
            const row = await client.query<{ bonus_type: string; multiplier: number; duration_minutes: number }>(
                "DELETE FROM player_lootbox_boosts WHERE player_id=$1 AND id::text=$2 RETURNING bonus_type,multiplier,duration_minutes", [user, key]);
            if (!row.rows[0]) throw new TradeError("Boost not found.", 409);
            details = row.rows[0];
        }
        const inserted = await client.query<{ id: string }>(`INSERT INTO trade_assets (trade_id,owner_id,kind,key,quantity,details)
            VALUES ($1,$2,$3,$4,$5,$6::jsonb) RETURNING id::text`, [id, user, kind, assetKey, quantity, JSON.stringify(details)]);
        if (kind === "companion") {
            const moved = await client.query("UPDATE companion_instances SET player_id=NULL,trade_asset_id=$1 WHERE id::text=$2 AND player_id=$3", [inserted.rows[0].id, key, user]);
            if (moved.rowCount !== 1) throw new Error("Companion escrow transfer failed");
        }
        await changed(client, id);
    });
    await invalidate([user]);
}

async function deliver(client: PoolClient, asset: TradeAsset, recipient: string): Promise<boolean> {
    if (asset.kind === "item") {
        const capacity = await client.query<{ backpack_key: string; used: string }>(
            `SELECT COALESCE(s.backpack_key,'small_pouch') AS backpack_key,
                (SELECT COALESCE(SUM(quantity),0)::text FROM player_items WHERE player_id=$1) AS used
             FROM players p LEFT JOIN player_scavenge_state s ON s.player_id=p.id WHERE p.id=$1`, [recipient]);
        const backpack = backpacks[capacity.rows[0]?.backpack_key];
        if (!backpack) throw new Error("Unknown equipped backpack");
        if (Number(capacity.rows[0].used) + asset.quantity > backpack.capacity) return false;
        await client.query(`INSERT INTO player_items (player_id,item_key,quantity) VALUES ($1,$2,$3)
            ON CONFLICT (player_id,item_key) DO UPDATE SET quantity=player_items.quantity+EXCLUDED.quantity`, [recipient, asset.key, asset.quantity]);
    } else if (asset.kind === "money") {
        const result = await client.query(`UPDATE players SET data=jsonb_set(data,'{balance}',
            to_jsonb(COALESCE((data->>'balance')::numeric,0)+$2))
            WHERE id=$1 AND COALESCE((data->>'balance')::numeric,0)+$2<=9007199254740991 RETURNING id`, [recipient, asset.quantity]);
        if (!result.rowCount) return false;
    } else if (asset.kind === "companion") {
        const moved = await client.query(
            "UPDATE companion_instances SET player_id=$1,trade_asset_id=NULL,is_new=is_new OR $1<>$3 WHERE trade_asset_id=$2 RETURNING id",
            [recipient, asset.id, asset.owner_id],
        );
        if (moved.rowCount !== 1) throw new Error("Companion trade escrow records are inconsistent");
        await client.query(`INSERT INTO player_companions (player_id,companion_key,quantity) VALUES ($1,$2,1)
            ON CONFLICT (player_id,companion_key) DO UPDATE SET quantity=player_companions.quantity+1`, [recipient, asset.key]);
    } else if (asset.kind === "lootbox") {
        if (asset.details.kind === "vote") {
            await client.query("INSERT INTO player_vote_crates (player_id,streak) VALUES ($1,$2)", [recipient, asset.details.streak]);
        } else {
            await client.query("INSERT INTO player_lootboxes (player_id,rarity) VALUES ($1,$2)", [recipient, asset.details.rarity]);
        }
    } else {
        await client.query(`INSERT INTO player_lootbox_boosts (player_id,bonus_type,multiplier,duration_minutes)
            VALUES ($1,$2,$3,$4)`, [recipient, asset.details.bonus_type, asset.details.multiplier, asset.details.duration_minutes]);
    }
    return true;
}

async function transfer(client: PoolClient, asset: TradeAsset, recipient: string): Promise<void> {
    const delivered = await deliver(client, asset, recipient);
    if (recipient !== asset.owner_id && (asset.kind === "item" || asset.kind === "companion")) {
        await recordAssetAcquisition(client, asset.kind, asset.key, recipient);
    }
    await client.query("UPDATE trade_assets SET recipient_id=$2,status=$3 WHERE id=$1",
        [asset.id, recipient, delivered ? "delivered" : "claim"]);
}

async function offers(client: PoolClient, id: string): Promise<TradeAsset[]> {
    const result = await client.query<TradeAsset>(`SELECT id::text,trade_id::text,owner_id,recipient_id,kind,key,quantity,details,status
        FROM trade_assets WHERE trade_id=$1 AND status='offer' ORDER BY id FOR UPDATE`, [id]);
    return result.rows;
}

export async function removeTradeAsset(user: string, id: string, revision: number, assetId: string): Promise<void> {
    await transaction(async client => {
        const trade = await lockTrade(client, id, user);
        assertActive(trade, revision);
        await lockPlayers(client, [user]);
        const asset = (await offers(client, id)).find(entry => entry.id === assetId && entry.owner_id === user);
        if (!asset) throw new TradeError("Offered asset not found.", 404);
        await transfer(client, asset, user);
        await changed(client, id);
    });
    await invalidate([user]);
}

export async function setTradeReady(user: string, id: string, revision: number): Promise<void> {
    await transaction(async client => {
        const trade = await lockTrade(client, id, user);
        assertActive(trade, revision);
        const column = trade.inviter === user ? "ready_a" : "ready_b";
        if (trade[column]) throw new TradeError("You are already ready.", 409);
        await client.query(`UPDATE trades SET ${column}=true,revision=revision+1,
            expires_at=clock_timestamp()+interval '1 hour' WHERE id=$1`, [id]);
    });
}

export async function confirmTrade(user: string, id: string, revision: number): Promise<void> {
    let players: string[] = [];
    await transaction(async client => {
        const trade = await lockTrade(client, id, user);
        assertActive(trade, revision);
        if (!trade.ready_a || !trade.ready_b) throw new TradeError("Both players must be ready first.", 409);
        const column = trade.inviter === user ? "confirm_a" : "confirm_b";
        if (trade[column]) throw new TradeError("You already confirmed this trade.", 409);
        const otherConfirmed = trade.inviter === user ? trade.confirm_b : trade.confirm_a;
        if (!otherConfirmed) {
            await client.query(`UPDATE trades SET ${column}=true,revision=revision+1,
                expires_at=clock_timestamp()+interval '1 hour' WHERE id=$1`, [id]);
            return;
        }
        players = [trade.inviter, trade.invitee];
        await lockPlayers(client, players);
        for (const asset of await offers(client, id))
            await transfer(client, asset, asset.owner_id === trade.inviter ? trade.invitee : trade.inviter);
        await client.query(`UPDATE trades SET ${column}=true,status='completed',revision=revision+1 WHERE id=$1`, [id]);
    });
    await invalidate(players);
}

async function closeTrade(client: PoolClient, trade: TradeRow, status: "cancelled" | "expired"): Promise<void> {
    await lockPlayers(client, [trade.inviter, trade.invitee]);
    for (const asset of await offers(client, trade.id)) await transfer(client, asset, asset.owner_id);
    await client.query("UPDATE trades SET status=$2,revision=revision+1 WHERE id=$1", [trade.id, status]);
}

export async function cancelTrade(user: string, id: string): Promise<void> {
    let players: string[] = [];
    await transaction(async client => {
        const trade = await lockTrade(client, id, user);
        if (trade.status !== "active" && trade.status !== "invited") throw new TradeError("Trade has already ended.", 409);
        players = [trade.inviter, trade.invitee];
        await closeTrade(client, trade, "cancelled");
    });
    await invalidate(players);
}

export async function claimTradeAsset(user: string, assetId: string): Promise<void> {
    await transaction(async client => {
        await lockPlayers(client, [user]);
        const result = await client.query<TradeAsset>(`SELECT id::text,trade_id::text,owner_id,recipient_id,kind,key,quantity,details,status
            FROM trade_assets WHERE id::text=$1 AND recipient_id=$2 AND status='claim' FOR UPDATE`, [assetId, user]);
        const asset = result.rows[0];
        if (!asset) throw new TradeError("Claim not found.", 404);
        if (!await deliver(client, asset, user)) throw new TradeError("Not enough backpack space or balance capacity.", 409);
        await client.query("UPDATE trade_assets SET status='delivered' WHERE id=$1", [assetId]);
    });
    await invalidate([user]);
}

export async function tickTrades(): Promise<void> {
    for (;;) {
        const players = await transaction(async client => {
            const result = await client.query<TradeRow>(`SELECT * FROM trades WHERE status IN ('invited','active')
                AND expires_at<=clock_timestamp() ORDER BY expires_at LIMIT 1 FOR UPDATE SKIP LOCKED`);
            if (!result.rows[0]) return null;
            const trade = result.rows[0];
            await closeTrade(client, trade, "expired");
            return [trade.inviter, trade.invitee];
        });
        if (!players) return;
        await invalidate(players);
    }
}
