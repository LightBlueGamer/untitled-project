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

// Skills profiles can be viewed without logging in when ?player= is given.
const skillsGuard: express.RequestHandler = (request, response, next) => {
    if (typeof request.query.player === 'string' && request.query.player.length > 0) return next()
    return requireLogin(request, response, next)
}

type Page = { paths: string[]; file: string; guard?: express.RequestHandler; legacy?: string }

/** Registers each page, plus `<legacy>.html` → 301 `<legacy>` (query string kept). */
function registerPages(pages: Page[]): void {
    for (const { paths, file, guard, legacy } of pages) {
        if (legacy) {
            app.get(`${legacy}.html`, (request, response) => {
                response.redirect(301, `${legacy}${request.url.slice(request.path.length)}`)
            })
        }
        const send: express.RequestHandler = async (_request, response) => {
            await website.sendPage(response, join(projectRoot, 'public', file))
        }
        if (guard) app.get(paths, guard, send)
        else app.get(paths, send)
    }
}

registerPages([
    { paths: ['/casino'], file: 'casino.html', guard: requireLogin, legacy: '/casino' },
    { paths: ['/battle'], file: 'battle.html', guard: requireLogin, legacy: '/battle' },
    { paths: ['/skills'], file: 'skills.html', guard: skillsGuard, legacy: '/skills' },
    { paths: ['/compendium', '/companions'], file: 'companions.html', legacy: '/companions' },
    { paths: ['/credits'], file: 'credits.html', legacy: '/credits' },
    { paths: ['/items'], file: 'items.html', legacy: '/items' },
    { paths: ['/item'], file: 'item.html', legacy: '/item' },
    { paths: ['/companion'], file: 'companion.html', legacy: '/companion' },
    { paths: ['/family'], file: 'family.html', legacy: '/family' },
    { paths: ['/wiki'], file: 'wiki.html', legacy: '/wiki' },
])

app.use(profilePages(projectRoot, website.sendPage))

registerPages([
    { paths: ['/store'], file: 'store.html', legacy: '/store' },
    { paths: ['/auction'], file: 'auction.html' },
    { paths: ['/trade'], file: 'trade.html', guard: requireLogin },
    { paths: ['/notifications', '/notifications.html'], file: 'notifications.html', guard: requireLogin },
])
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

/** Runs a maintenance task on an interval, skipping a run while the previous one is still going. */
function every(ms: number, label: string, task: () => Promise<unknown>): void {
    let running = false
    setInterval(() => {
        if (running) return
        running = true
        void task().catch(error => console.error(`${label} failed:`, error))
            .finally(() => { running = false })
    }, ms).unref()
}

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
    every(60_000, 'Auction maintenance', tickAuctions)
    every(60_000, 'Bot Shop maintenance', tickBotShop)
    every(30_000, 'House Learns maintenance', tickHouseLearns)
    every(5_000, 'Companion duel maintenance', tickCompanionDuels)
    every(60_000, 'Trade maintenance', tickTrades)
    every(60_000, 'Base breeding maintenance', tickBaseBreeding)
    every(10_000, 'Base income maintenance', tickBaseIncome)
    every(10_000, 'Notification timers', tickNotificationTimers)
    every(2_000, 'Notification delivery', tickNotificationPush)
    every(60_000, 'Item price sampling', sampleItemPrices)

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
