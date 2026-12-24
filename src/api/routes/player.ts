import { json, Router } from 'express'
import Player from '../../classes/Player.js'
import { loadSession } from '../../web/auth.js'
import { ownAccountUpdate } from '../../web/ownAccount.js'
import { getPool } from '../../core/database.js'
import { getDiscordProfile } from '../../web/discordProfile.js'
import { anonymousName } from '../../web/anonymousPlayers.js'
import { profileNameEvents } from '../../web/profileNameEvents.js'
import { getVoteStatus } from '../../game/players/voteStorage.js'
import { currentVoteStreak, voteMilestoneReward, voteMilestones, voteStreakRewards } from '../../resources/votes.js'
import { getNetWorthProfile, getPublicNetWorths } from '../../game/players/netWorth.js'
import { getProfileBadges } from '../../game/players/profileBadges.js'
import { notDeletedPlayer } from '../../game/players/deletedPlayers.js'

const router = Router()

async function voteProfile(playerId: string) {
    try {
        const status = await getVoteStatus(playerId)
        const totalVotes = status?.total_votes ?? 0
        const boost = status?.boost_active && status.boost_expires_at
            ? { multiplier: status.boost_multiplier, expiresAt: status.boost_expires_at }
            : null
        return {
            streak: currentVoteStreak(status),
            totalVotes,
            boost,
            milestones: voteMilestones.map(votes => ({ votes, reached: totalVotes >= votes })),
            milestoneReward: voteMilestoneReward,
            streakRewards: voteStreakRewards(),
        }
    } catch (error) {
        console.error('Failed to load vote profile:', error)
        return null
    }
}

router.get('/me/settings', async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    try {
        const user = await loadSession(request.headers.cookie)
        if (!user) {
            response.status(401).json({ error: 'Login required' })
            return
        }
        const result = await getPool().query<{ detailed_overview: boolean }>(
            'SELECT detailed_overview FROM user_preferences WHERE user_id = $1', [user.id],
        )
        response.json({ detailedOverview: result.rows[0]?.detailed_overview ?? false })
    } catch (error) {
        console.error('Failed to load profile settings:', error)
        response.status(500).json({ error: 'Could not load profile settings.' })
    }
})

router.put('/me/settings', ownAccountUpdate, json({ limit: '4kb' }), async (request, response) => {
    if (typeof request.body?.detailedOverview !== 'boolean') {
        response.status(400).json({ error: 'Invalid detailed overview setting.' })
        return
    }
    try {
        await getPool().query(
            `INSERT INTO user_preferences (user_id, detailed_overview) VALUES ($1, $2)
             ON CONFLICT (user_id) DO UPDATE SET detailed_overview = EXCLUDED.detailed_overview`,
            [response.locals.userId, request.body.detailedOverview],
        )
        response.json({ detailedOverview: request.body.detailedOverview })
    } catch (error) {
        console.error('Failed to save profile settings:', error)
        response.status(500).json({ error: 'Could not save profile settings.' })
    }
})

router.get('/', async (_request, response) => {
    try {
        const netWorths = await getPublicNetWorths().catch(error => {
            console.error('Failed to calculate net worth:', error)
            return new Map<string, number>()
        })
        const result = await getPool().query<{
            id: string; name: string | null; prestige: number | null;
            level: number | null; experience: number | null; balance: number | null;
        }>(`SELECT id, data->>'name' AS name,
                COALESCE(data->'prestige', '0'::jsonb) AS prestige,
                COALESCE(data->'level', '1'::jsonb) AS level,
                COALESCE(data->'experience', '0'::jsonb) AS experience,
                COALESCE(data->'balance', '0'::jsonb) AS balance
            FROM players WHERE ${notDeletedPlayer()} ORDER BY id`)
        response.setHeader('Cache-Control', 'no-store')
        response.json(result.rows.map(player => ({ ...player, name: player.name ?? player.id, netWorth: netWorths.get(player.id) ?? null })))
    } catch (error) {
        console.error('Failed to fetch player data:', error)
        response.status(500).json({ error: 'Failed to fetch player data' })
    }
})

router.get('/:id', async (request, response) => {
    try {
        const player = await Player.findById(request.params.id)

        if (!player) {
            response.status(404).json({ error: 'Player not found' })
            return
        }

        const [discord, votes, badges] = await Promise.all([player.anonymous ? null : getDiscordProfile(player.id), voteProfile(player.id), getProfileBadges(player.id)])
        const profileBonuses = player.getProfileBonuses(votes?.boost?.multiplier)
        response.setHeader('Cache-Control', 'no-store')
        response.json({ ...player.toJSON(), requiredXP: player.xpForNextLevel(player.level),
            profileBonuses: votes ? profileBonuses : { ...profileBonuses, messageRewards: null }, discord, votes, badges })
    } catch (error) {
        console.error('Failed to fetch player data:', error)
        response.status(500).json({ error: 'Failed to fetch player data' })
    }
})

router.put('/me/name', ownAccountUpdate, json({ limit: '4kb' }), async (request, response) => {
    const name = typeof request.body?.name === 'string' ? request.body.name.trim() : ''
    if (!name || Array.from(name).length > 32 || /[@<>\p{C}]/u.test(name)) {
        response.status(400).json({ error: 'Choose a name of 1–32 characters without @, angle brackets, or control characters.' })
        return
    }
    try {
        if (name.toLowerCase() === response.locals.username?.toLowerCase()) {
            const current = await getPool().query<{ anonymous: boolean }>(
                "SELECT data->'anonymous' = 'true'::jsonb AS anonymous FROM players WHERE id = $1", [response.locals.userId],
            )
            if (current.rows[0]?.anonymous) {
                response.status(400).json({ error: 'That is your Discord username. Choose another name or turn off anonymous mode first.' })
                return
            }
        }
        const result = await getPool().query(
            "UPDATE players SET data = jsonb_set(data, '{name}', to_jsonb($2::text), true) WHERE id = $1 RETURNING id",
            [response.locals.userId, name],
        )
        if (!result.rowCount) {
            response.status(404).json({ error: 'Player not found. Participate in Discord first.' })
            return
        }
        profileNameEvents.emit('changed', response.locals.userId, name)
        try {
            await Player.invalidate(response.locals.userId)
        } catch (error) {
            console.error('Name saved but player cache could not be refreshed:', error)
            response.status(500).json({ error: 'Your name was saved, but the cache could not be refreshed. Please try again.' })
            return
        }
        response.json({ name })
    } catch (error) {
        console.error('Failed to update player name:', error)
        response.status(500).json({ error: 'Could not update your name. Please try again.' })
    }
})

router.put('/me/anonymous', ownAccountUpdate, json({ limit: '4kb' }), async (request, response) => {
    const anonymous: unknown = request.body?.anonymous
    if (typeof anonymous !== 'boolean') {
        response.status(400).json({ error: 'Invalid anonymous mode setting.' })
        return
    }
    const { userId, username } = response.locals
    try {
        const discord = await getDiscordProfile(userId)
        const usernames = [...new Set([username, discord?.username].filter(value => typeof value === 'string').map(value => value.toLowerCase()))]
        const result = await getPool().query<{ name: string }>(
            `UPDATE players SET data = data || jsonb_build_object('anonymous', $2::boolean, 'name', CASE
                WHEN $2::boolean AND (btrim(COALESCE(data->>'name', '')) = '' OR lower(data->>'name') = ANY($3::text[])) THEN $4::text
                WHEN NOT $2::boolean AND data->>'name' = $4::text THEN $5::text
                ELSE data->>'name' END)
             WHERE id = $1 RETURNING data->>'name' AS name`,
            [userId, anonymous, usernames, anonymousName, discord?.username ?? username],
        )
        if (!result.rowCount) {
            response.status(404).json({ error: 'Player not found. Participate in Discord first.' })
            return
        }
        const { name } = result.rows[0]
        profileNameEvents.emit('changed', userId, name)
        await getPool().query(
            `UPDATE companion_battles SET state = jsonb_set(state, '{opponent,name}', to_jsonb($2::text))
             WHERE state->'opponent'->>'id' = $1`,
            [userId, name],
        )
        await Player.invalidate(userId)
        response.json({ anonymous, name })
    } catch (error) {
        console.error('Failed to update anonymous mode:', error)
        response.status(500).json({ error: 'Could not finish updating anonymous mode. Please try again.' })
    }
})

router.get('/:id/net-worth', async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    try {
        const user = await loadSession(request.headers.cookie)
        const netWorth = await getNetWorthProfile(request.params.id, user?.id === request.params.id)
        if (!netWorth) {
            response.status(404).json({ error: 'Player not found' })
            return
        }
        response.json(netWorth)
    } catch (error) {
        console.error('Failed to load net worth:', error)
        response.status(500).json({ error: 'Could not load net worth.' })
    }
})

router.get('/:id/requiredXP', async (request, response) => {
    try {
        const player = await Player.findById(request.params.id)

        if (!player) {
            response.status(404).json({ error: 'Player not found' })
            return
        }

        response.json({ requiredXP: player.xpForNextLevel(player.level) })
    } catch (error) {
        console.error('Failed to fetch required XP:', error)
        response.status(500).json({ error: 'Failed to fetch required XP' })
    }
})

export default router
