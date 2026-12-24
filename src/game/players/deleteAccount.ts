import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { ADVISORY_LOCKS } from "../../core/advisoryLocks.js";
import { getCache, getPool } from "../../core/database.js";
import { recordOpsEvent } from "../../core/opsEvents.js";
import { getCompanion } from "../../resources/companions.js";
import { items, ItemCategory } from "../../resources/items.js";
import { forgetDebugLogs } from "../../web/debugSettings.js";
import type { CompanionBattle } from "../companions/companionBattle.js";
import { addResaleStock } from "../items/itemStorage.js";
import { deletionBlockers, describeBlockers } from "./accountDeletion.js";
import { deletedPlayerName, deletedPlayerPrefix } from "./deletedPlayers.js";

const sharedColumns: readonly (readonly [table: string, column: string])[] = [
    ["trades", "inviter"], ["trades", "invitee"], ["trade_assets", "owner_id"], ["trade_assets", "recipient_id"],
    ["auctions", "seller_id"], ["auctions", "high_bidder"], ["auction_bids", "bidder_id"], ["auction_claims", "player_id"],
    ["companion_duels", "player_one"], ["companion_duels", "player_two"],
    ["bot_shop_purchases", "player_id"], ["bot_shop_resale_contributions", "player_id"], ["casino_bets", "user_id"],
    ["companion_events", "player_id"], ["companion_encounters", "caught_by"], ["companion_channel_state", "last_user_id"],
];

const ownedColumns: readonly (readonly [table: string, column: string])[] = [
    ["base_breeding_pairs", "player_id"], ["base_eggs", "player_id"], ["base_farm_fields", "player_id"],
    ["base_buildings", "player_id"], ["base_items", "player_id"], ["player_bases", "player_id"],
    ["companion_team_instances", "player_id"], ["player_companion_teams", "player_id"], ["player_companions", "player_id"],
    ["companion_battles", "player_id"], ["companion_practice_discord_messages", "player_id"],
    ["companion_duel_queue", "player_id"], ["companion_duel_challenges", "challenger"], ["companion_duel_challenges", "challenged"],
    ["companion_duel_discord_messages", "owner_id"], ["trade_discord_notifications", "user_id"], ["auction_notifications", "player_id"],
    ["house_learns_matches", "player_id"], ["robbery_cooldowns", "player_id"], ["asset_acquisitions", "player_id"],
    ["player_items", "player_id"], ["player_scavenge_state", "player_id"], ["player_item_bonuses", "player_id"],
    ["player_lootboxes", "player_id"], ["player_lootbox_boosts", "player_id"], ["player_recipe_pins", "player_id"],
    ["player_sale_protections", "player_id"], ["notification_recipe_state", "player_id"],
    ["player_votes", "player_id"], ["vote_events", "player_id"], ["player_vote_crates", "player_id"], ["player_daily_worth", "player_id"],
    ["bot_shop_alerts", "player_id"], ["casino_cashback", "user_id"], ["casino_lobby_escrow", "user_id"],
    ["guild_level_players", "user_id"], ["guild_level_role_queue", "user_id"], ["user_preferences", "user_id"], ["profile_card_art", "user_id"],
    ["notifications", "user_id"], ["notification_push_subscriptions", "user_id"], ["notification_timers", "user_id"],
    ["notification_preferences", "user_id"], ["notification_preference_users", "user_id"],
    ["ops_push_subscriptions", "user_id"], ["beta_testers", "user_id"],
];

async function sellItems(client: PoolClient, playerId: string, standIn: string): Promise<void> {
    const owned = await client.query<{ key: string; quantity: string }>(
        `SELECT key, sum(quantity)::text AS quantity FROM (
            SELECT item_key AS key, quantity::bigint AS quantity FROM player_items WHERE player_id=$1
            UNION ALL SELECT item_key, quantity::bigint FROM base_items WHERE player_id=$1
            UNION ALL SELECT key, quantity::bigint FROM trade_assets WHERE recipient_id=$1 AND status='claim' AND kind='item'
            UNION ALL SELECT asset->>'key', (asset->>'quantity')::bigint FROM auction_claims
                WHERE player_id=$1 AND claimed_at IS NULL AND asset->>'kind'='item'
         ) owned GROUP BY key ORDER BY key`, [playerId],
    );
    for (const { key, quantity } of owned.rows) {
        const item = Object.hasOwn(items, key) ? items[key] : undefined;
        if (!item || item.price <= 0 || item.category === ItemCategory.Backpack) continue;
        await addResaleStock(client, standIn, key, Number(quantity));
    }
}

async function sellCompanions(client: PoolClient, playerId: string, standIn: string): Promise<void> {
    const moved = await client.query<{ id: string; key: string }>(
        `UPDATE companion_instances SET player_id=$2, base_player_id=NULL, auction_id=NULL, nickname=NULL, is_new=FALSE, breed_ready_at=NULL
         WHERE player_id=$1 OR base_player_id=$1
            OR auction_id IN (SELECT auction_id FROM auction_claims WHERE player_id=$1 AND claimed_at IS NULL)
         RETURNING id::text, companion_key AS key`, [playerId, standIn],
    );
    await client.query(
        `INSERT INTO player_companions (player_id, companion_key, quantity)
         SELECT player_id, companion_key, count(*)::int FROM companion_instances WHERE player_id=$1 GROUP BY player_id, companion_key`,
        [standIn],
    );
    const sellable = moved.rows.filter(row => getCompanion(row.key)).map(row => row.id);
    await client.query("INSERT INTO mall_companions (instance_id) SELECT unnest($1::bigint[])", [sellable]);
}

async function clearWrittenText(client: PoolClient, playerId: string): Promise<void> {
    const withoutNicknames = (asset: string) => `CASE WHEN jsonb_typeof(${asset}->'details'->'companions')='array'
        THEN jsonb_set(${asset},'{details,companions}',COALESCE((SELECT jsonb_agg(c - 'nickname' ORDER BY position)
            FROM jsonb_array_elements(${asset}->'details'->'companions') WITH ORDINALITY AS copies(c,position)),'[]'::jsonb))
        ELSE ${asset} END`;
    await client.query(
        `UPDATE auctions SET title=COALESCE(NULLIF(asset->>'name',''),'Auction'), description='', asset=${withoutNicknames("asset")}
         WHERE seller_id=$1`, [playerId],
    );
    await client.query(
        `UPDATE auction_claims c SET asset=${withoutNicknames("c.asset")} FROM auctions a WHERE a.id=c.auction_id AND a.seller_id=$1`, [playerId],
    );
    await client.query("UPDATE trade_assets SET details=details #- '{companion,nickname}' WHERE owner_id=$1 AND kind='companion'", [playerId]);
    const duels = await client.query<{ id: string; one: boolean; state: CompanionBattle }>(
        "SELECT id, player_one=$1 AS one, state FROM companion_duels WHERE player_one=$1 OR player_two=$1", [playerId],
    );
    for (const { id, one, state } of duels.rows) {
        const team = (one ? state.player : state.bot)?.team ?? [];
        const nicknamed = team.filter(member => member.name !== (getCompanion(member.key)?.name ?? member.name));
        if (!nicknamed.length) continue;
        for (const member of nicknamed) member.name = getCompanion(member.key)!.name;
        state.log = ["Battle complete."];
        state.events = [];
        await client.query("UPDATE companion_duels SET state=$2::jsonb WHERE id=$1", [id, JSON.stringify(state)]);
    }
}

async function clearSharedStorage(playerId: string): Promise<void> {
    const cache = getCache();
    await cache.del([`player:${playerId}`, `discord-profile:${playerId}`, `blackjack:${playerId}`, `painiataro:${playerId}`]);
    for await (const keys of cache.scanIterator({ MATCH: "login-session:*", COUNT: 200 })) {
        for (const key of keys) {
            const session = await cache.get(key);
            if (session?.includes(playerId) && (JSON.parse(session) as { id?: unknown }).id === playerId) await cache.del(key);
        }
    }
    for await (const keys of cache.scanIterator({ MATCH: "companion:aura:*", COUNT: 200 })) {
        for (const key of keys) await cache.zRem(key, playerId);
    }
    await forgetDebugLogs(playerId);
}

type DeletionResult = "deleted" | "blocked" | "waiting" | "skipped";

async function deleteAccount(requestId: string): Promise<{ result: DeletionResult; open?: string }> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        for (const lock of [ADVISORY_LOCKS.accountDeletion, ADVISORY_LOCKS.auctions, ADVISORY_LOCKS.companionDuels, ADVISORY_LOCKS.botShop]) {
            await client.query("SELECT pg_advisory_xact_lock($1)", [lock]);
        }
        const finish = async (result: DeletionResult, open?: string) => {
            await client.query("COMMIT");
            return { result, open };
        };
        const found = await client.query<{ player_id: string | null }>("SELECT player_id FROM account_deletion_requests WHERE id=$1", [requestId]);
        const playerId = found.rows[0]?.player_id;
        if (!playerId) return await finish("skipped");
        const player = await client.query("SELECT id FROM players WHERE id=$1 FOR UPDATE", [playerId]);
        const request = await client.query<{ blocked: boolean }>(
            `SELECT blocked_at IS NOT NULL AS blocked FROM account_deletion_requests
             WHERE id=$1 AND status='approved' AND delete_after<=clock_timestamp() FOR UPDATE`, [requestId],
        );
        if (!player.rowCount || !request.rows[0]) return await finish("skipped");
        const blockers = await deletionBlockers(playerId, client);
        if (!blockers.clear) {
            await client.query("UPDATE account_deletion_requests SET blocked_at=COALESCE(blocked_at,clock_timestamp()) WHERE id=$1", [requestId]);
            return await finish(request.rows[0].blocked ? "waiting" : "blocked", describeBlockers(blockers));
        }
        const seated = await client.query(
            "SELECT 1 FROM casino_lobbies WHERE jsonb_path_exists(data,'$.members[*] ? (@.id == $id)',jsonb_build_object('id',$1::text)) LIMIT 1", [playerId],
        );
        if (seated.rowCount) return await finish("waiting");

        const standIn = `${deletedPlayerPrefix}${randomUUID()}`;
        await client.query("INSERT INTO players (id,data) VALUES ($1,jsonb_build_object('name',$2::text,'deleted',true))", [standIn, deletedPlayerName]);
        await client.query("DELETE FROM notification_preferences WHERE user_id=$1", [standIn]);
        await client.query("DELETE FROM notification_preference_users WHERE user_id=$1", [standIn]);

        await clearWrittenText(client, playerId);
        for (const [table, column] of [["base_breeding_pairs", "player_id"], ["companion_team_instances", "player_id"], ["player_companions", "player_id"]]) {
            await client.query(`DELETE FROM ${table} WHERE ${column}=$1`, [playerId]);
        }
        await sellCompanions(client, playerId, standIn);
        await sellItems(client, playerId, standIn);
        await client.query("UPDATE trade_assets SET status='delivered' WHERE recipient_id=$1 AND status='claim'", [playerId]);
        await client.query("UPDATE auction_claims SET claimed_at=clock_timestamp() WHERE player_id=$1 AND claimed_at IS NULL", [playerId]);
        await client.query(
            `UPDATE companion_duels SET due_one=CASE WHEN player_one=$1 THEN 0 ELSE due_one END,
                due_two=CASE WHEN player_two=$1 THEN 0 ELSE due_two END WHERE player_one=$1 OR player_two=$1`, [playerId],
        );
        await client.query(
            `UPDATE companion_battles SET state=jsonb_set(state,'{opponent}',jsonb_build_object('id',$2::text,'name',$3::text))
             WHERE state->'opponent'->>'id'=$1`, [playerId, standIn, deletedPlayerName],
        );
        await client.query(
            `UPDATE bot_shop_resale_contributions kept SET quantity=kept.quantity+old.quantity FROM bot_shop_resale_contributions old
             WHERE kept.player_id=$2 AND old.player_id=$1 AND old.item_key=kept.item_key`, [playerId, standIn],
        );
        await client.query(
            `DELETE FROM bot_shop_resale_contributions old WHERE old.player_id=$1 AND EXISTS (
                SELECT 1 FROM bot_shop_resale_contributions kept WHERE kept.player_id=$2 AND kept.item_key=old.item_key)`, [playerId, standIn],
        );
        for (const [table, column] of sharedColumns) {
            await client.query(`UPDATE ${table} SET ${column}=$2 WHERE ${column}=$1`, [playerId, standIn]);
        }
        for (const [table, column] of ownedColumns) {
            await client.query(`DELETE FROM ${table} WHERE ${column}=$1`, [playerId]);
        }
        await client.query("DELETE FROM house_learns_profiles WHERE id='player:' || $1::text", [playerId]);
        await client.query(
            "UPDATE ops_events SET title=replace(title,$1,'[deleted]'), body=replace(body,$1,'[deleted]') WHERE strpos(title,$1)>0 OR strpos(body,$1)>0", [playerId],
        );
        await client.query("DELETE FROM players WHERE id=$1", [playerId]);
        await client.query("DELETE FROM account_deletion_requests WHERE player_id=$1 AND id<>$2", [playerId, requestId]);
        await client.query("UPDATE account_deletion_requests SET reviewed_by=NULL WHERE reviewed_by=$1", [playerId]);
        await client.query(
            "UPDATE account_deletion_requests SET status='cleaning', reason=NULL, note=NULL, message=NULL, blocked_at=NULL WHERE id=$1", [requestId],
        );
        return await finish("deleted");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}

export async function tickAccountDeletions(): Promise<number> {
    const failures: unknown[] = [];
    let deleted = 0;
    const due = await getPool().query<{ id: string }>(
        "SELECT id::text FROM account_deletion_requests WHERE status='approved' AND delete_after<=clock_timestamp() ORDER BY delete_after, id",
    );
    for (const { id } of due.rows) {
        try {
            const { result, open } = await deleteAccount(id);
            if (result === "deleted") deleted++;
            if (result === "blocked") {
                await recordOpsEvent({
                    source: "api", kind: "deletion_blocked", level: "error", title: `Account deletion #${id} is waiting`,
                    body: `The player still has open ${open}. Deletion is retried every minute.`,
                });
            }
        } catch (error) { failures.push(error); }
    }
    const cleaning = await getPool().query<{ id: string; player_id: string }>(
        "SELECT id::text, player_id FROM account_deletion_requests WHERE status='cleaning' ORDER BY id",
    );
    for (const { id, player_id: playerId } of cleaning.rows) {
        try {
            await clearSharedStorage(playerId);
            await getPool().query(
                "UPDATE account_deletion_requests SET status='completed', player_id=NULL, completed_at=clock_timestamp() WHERE id=$1", [id],
            );
        } catch (error) { failures.push(error); }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, `${failures.length} account deletion step(s) failed`);
    return deleted;
}
