import express, { type ErrorRequestHandler } from 'express'
import apiRouter from './api/router.js'
import casinoRouter from './api/casino.js'
import { restoreLobbies, startLobbyLoop, stopLobbyLoop } from './api/lobbies.js'
import { authApiRouter, authRouter, discordOAuthCallback, refreshSession, requireDeveloper, requireLogin } from './web/auth.js'
import developerRouter from './api/developer.js'
import adminRouter from './api/admin.js'
import { disconnect, initDatabase, initRedis } from './core/database.js'
import { tickAuctions } from './game/economy/auctionStorage.js'
import { tickBotShop } from './game/economy/botShop.js'
import { recoverHouseLearns, tickHouseLearns } from './game/casino/houseLearnsStorage.js'
import { tickCompanionDuels } from './game/companions/companionDuelStorage.js'
import { profilePages } from './web/profilePages.js'
import { changelogPages } from './web/changelogPages.js'
import votesRouter from './api/votes.js'
import { tickTrades } from './game/economy/tradeStorage.js'
import { tickBaseBreeding, tickBaseIncome } from './game/base/baseStorage.js'
import { tickNotificationPush, tickNotificationTimers } from './game/players/notifications.js'
import { websiteAssets } from './web/websiteAssets.js'
import { readdir } from 'node:fs/promises'
import { sampleItemPrices } from './game/items/itemPriceHistory.js'
import profileCardArtRouter from './api/profileCardArt.js'
import { requireBetaTester } from './web/betaAccess.js'

import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express()
const projectRoot = resolve(__dirname, '..')
const port = Number(process.env.PORT) || 3000
const website = websiteAssets(projectRoot)

app.use(refreshSession)

app.get('/api/site-version', async (_request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.json({ version: await website.version() })
})
app.use(changelogPages(projectRoot, website.sendPage))
app.use('/api/topgg/vote', votesRouter)
app.use('/api', apiRouter)
app.use('/api/auth', authApiRouter)
app.use('/api/casino', express.json(), (request, response, next) => {
    const isBetaPainiataro = request.path.startsWith('/painiataro/')
        || request.path === '/painiataro';
    if (request.get('X-Beta-Mode') === '1'
        && !isBetaPainiataro
        && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
        response.status(403).json({ error: 'Beta mode is read-only. This action was not applied.' })
        return
    }
    next()
}, casinoRouter)
app.use('/api/developer', requireDeveloper, express.json({ limit: '22mb' }), developerRouter)
app.use('/api/admin', adminRouter)
app.use('/api/profile-card-art', profileCardArtRouter)
app.use('/auth', authRouter)

app.get(['/developer', '/developer.html'], requireDeveloper, async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'private', 'developer.html'))
})

app.get('/developer/companions', requireDeveloper, async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'private', 'admin-compendium.html'))
})

app.get('/beta', requireBetaTester, async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'private', 'beta.html'))
})

app.get('/beta/casino', requireBetaTester, async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'public', 'casino.html'))
})

app.get(['/admin', '/admin.html', '/admin/:guildId'], requireLogin, async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'private', 'admin.html'))
})

app.get('/profile-art-review', requireLogin, async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'private', 'profile-art-review.html'))
})

const configuredRedirectUri = process.env.DISCORD_REDIRECT_URI
if (configuredRedirectUri) {
    let callbackPath: string
    try {
        callbackPath = new URL(configuredRedirectUri).pathname
    } catch (error) {
        throw new Error('DISCORD_REDIRECT_URI must be a valid absolute URL', {
            cause: error,
        })
    }

    app.get(callbackPath, discordOAuthCallback)
}

app.get('/casino.html', (request, response) => {
    response.redirect(301, `/casino${request.url.slice(request.path.length)}`)
})

app.get('/casino', requireLogin, async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'public', 'casino.html'))
})

app.get('/battle.html', (request, response) => response.redirect(301, `/battle${request.url.slice(request.path.length)}`))
app.get('/battle', requireLogin, async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'public', 'battle.html'))
})

app.get('/skills.html', (request, response) => {
    response.redirect(301, `/skills${request.url.slice(request.path.length)}`)
})

app.get('/skills', (request, response, next) => {
    if (typeof request.query.player === 'string' && request.query.player.length > 0) return next()
    return requireLogin(request, response, next)
}, async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'public', 'skills.html'))
})

app.get('/companions.html', (request, response) => {
    response.redirect(301, `/companions${request.url.slice(request.path.length)}`)
})

app.get(['/compendium', '/companions'], async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'public', 'companions.html'))
})

app.get('/credits.html', (request, response) => response.redirect(301, `/credits${request.url.slice(request.path.length)}`))
app.get('/credits', async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'public', 'credits.html'))
})

app.get('/items.html', (request, response) => {
    response.redirect(301, `/items${request.url.slice(request.path.length)}`)
})

app.get('/items', async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'public', 'items.html'))
})

app.get('/item.html', (request, response) => {
    response.redirect(301, `/item${request.url.slice(request.path.length)}`)
})

app.get('/item', async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'public', 'item.html'))
})

app.get('/companion.html', (request, response) => {
    response.redirect(301, `/companion${request.url.slice(request.path.length)}`)
})

app.get('/companion', async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'public', 'companion.html'))
})

app.get('/family.html', (request, response) => {
    response.redirect(301, `/family${request.url.slice(request.path.length)}`)
})

app.get('/family', async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'public', 'family.html'))
})

app.get('/wiki.html', (request, response) => {
    response.redirect(301, `/wiki${request.url.slice(request.path.length)}`)
})

app.get('/wiki', async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'public', 'wiki.html'))
})

app.use(profilePages(projectRoot, website.sendPage))

app.get('/store.html', (request, response) => response.redirect(301, `/store${request.url.slice(request.path.length)}`))
app.get('/store', async (_request, response) => { await website.sendPage(response, join(projectRoot, 'public', 'store.html')) })
app.get('/auction', async (_request, response) => { await website.sendPage(response, join(projectRoot, 'public', 'auction.html')) })
app.get('/trade', requireLogin, async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'public', 'trade.html'))
})
app.get(['/notifications', '/notifications.html'], requireLogin, async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'public', 'notifications.html'))
})
app.get(['/base.html', '/base'], (_request, response) => {
    response.redirect(302, '/profile?view=profile&tab=base')
})

app.get('/', async (request, response) => {
    if (['id', 'view', 'authError'].some(key => key in request.query)) {
        response.redirect(302, `/leaderboard${request.url.slice(request.path.length)}`)
        return
    }
    await website.sendPage(response, join(projectRoot, 'public', 'index.html'))
})

// The public page list is read once; new pages need a restart, like any deploy.
let publicPages: Promise<Set<string>> | undefined
function publicPageNames(): Promise<Set<string>> {
    publicPages ??= readdir(join(projectRoot, 'public')).then(names => new Set(names))
    return publicPages
}

app.use(async (request, response, next) => {
    const name = request.path.slice(1)
    if ((request.method === 'GET' || request.method === 'HEAD')
        && /^[a-z0-9_-]+\.html$/i.test(name)
        && (await publicPageNames()).has(name)) {
        await website.sendPage(response, join(projectRoot, 'public', name))
        return
    }
    next()
})
app.use(website.cacheHeaders)
app.use(express.static(join(projectRoot, 'public')))

// Last-resort handler: API clients get JSON instead of Express's HTML error page.
const apiErrorHandler: ErrorRequestHandler = (error: unknown, request, response, next) => {
    if (!request.path.startsWith('/api/') || response.headersSent) {
        next(error)
        return
    }
    console.error(`Unhandled API error on ${request.method} ${request.path}:`, error)
    const status = typeof error === 'object' && error !== null && 'status' in error
        && typeof error.status === 'number' && error.status >= 400 && error.status < 600
        ? error.status
        : 500
    response.status(status).json({ error: status >= 500 ? 'Internal server error' : 'Bad request' })
}
app.use(apiErrorHandler)

async function startServer(): Promise<void> {
    await initDatabase()
    await initRedis()
    await recoverHouseLearns()
    await restoreLobbies()
    startLobbyLoop()
    await tickAuctions()
    await tickBotShop()
    await tickTrades()
    await tickBaseBreeding()
    await tickBaseIncome()
    await tickNotificationTimers()
    await sampleItemPrices()
    let pushRunning = false
    setInterval(() => {
        void tickAuctions().catch(error => console.error('Auction maintenance failed:', error))
    }, 60_000).unref()
    setInterval(() => {
        void tickBotShop().catch(error => console.error('Bot Shop maintenance failed:', error))
    }, 60_000).unref()
    setInterval(() => {
        void tickHouseLearns().catch(error => console.error('House Learns maintenance failed:', error))
    }, 30_000).unref()
    setInterval(() => {
        void tickCompanionDuels().catch(error => console.error('Companion duel maintenance failed:', error))
    }, 5_000).unref()
    setInterval(() => {
        void tickTrades().catch(error => console.error('Trade maintenance failed:', error))
    }, 60_000).unref()
    setInterval(() => {
        void tickBaseBreeding().catch(error => console.error('Base breeding maintenance failed:', error))
    }, 60_000).unref()
    setInterval(() => {
        void tickBaseIncome().catch(error => console.error('Base income maintenance failed:', error))
        void tickNotificationTimers().catch(error => console.error('Notification timers failed:', error))
    }, 10_000).unref()
    setInterval(() => {
        if (pushRunning) return
        pushRunning = true
        void tickNotificationPush().catch(error => console.error('Notification delivery failed:', error))
            .finally(() => { pushRunning = false })
    }, 2_000).unref()
    setInterval(() => {
        void sampleItemPrices().catch(error => console.error('Item price sampling failed:', error))
    }, 60_000).unref()

    const server = app.listen(port, () => {
        console.log(`Server listening on http://localhost:${port}`)
    })

    let shuttingDown = false
    const shutdown = async (signal: string): Promise<void> => {
        if (shuttingDown) return
        shuttingDown = true
        console.log(`Received ${signal}. Shutting down...`)
        const forceExit = setTimeout(() => {
            console.error('Shutdown timed out; exiting.')
            process.exit(1)
        }, 10_000)
        forceExit.unref()
        try {
            await new Promise<void>(resolve => {
                server.close(() => resolve())
                server.closeIdleConnections()
            })
            await stopLobbyLoop()
            await disconnect()
            process.exit(0)
        } catch (error) {
            console.error('Shutdown failed:', error)
            process.exit(1)
        }
    }
    process.once('SIGINT', () => { void shutdown('SIGINT') })
    process.once('SIGTERM', () => { void shutdown('SIGTERM') })
}

void startServer().catch((error: unknown) => {
    console.error('Failed to start server:', error)
    process.exitCode = 1
})
