// The Express app: middleware, API routers and page routes.
// Importing this module has no side effects beyond building the app;
// src/server.ts initializes storage, starts maintenance jobs and listens.
import express, { type ErrorRequestHandler } from 'express'
import apiRouter from './api/router.js'
import casinoRouter from './api/casino.js'
import { authApiRouter, authRouter, discordOAuthCallback, loadSession, refreshSession, requireDeveloper, requireLogin } from './web/auth.js'
import developerRouter from './api/developer.js'
import opsRouter from './api/ops.js'
import statusRouter from './api/status.js'
import clientErrorsRouter from './api/clientErrors.js'
import { describeError, recordOpsEvent } from './core/opsEvents.js'
import adminRouter from './api/admin.js'
import { profilePages } from './web/profilePages.js'
import { changelogPages } from './web/changelogPages.js'
import votesRouter from './api/votes.js'
import { websiteAssets } from './web/websiteAssets.js'
import { readdir } from 'node:fs/promises'
import profileCardArtRouter from './api/profileCardArt.js'
import { requireBetaTester } from './web/betaAccess.js'
import { rateLimit } from './web/rateLimit.js'
import { securityHeaders } from './web/securityHeaders.js'

import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express()
const projectRoot = resolve(__dirname, '..')
const website = websiteAssets(projectRoot)

app.disable('x-powered-by')
app.use(securityHeaders)
app.use(refreshSession)

// Rate limits. Actions (POST/PUT/PATCH/DELETE) and reads are limited separately so that normal
// page polling (lobbies poll every second per tab) never competes with a player's own actions.
const authLimit = rateLimit({ name: 'auth', limit: 10, windowSeconds: 60, by: 'ip', methods: 'all' })
app.use('/api/casino', rateLimit({ name: 'casino', limit: 20, windowSeconds: 10, by: 'user', methods: 'writes' }))
app.use(['/api/trades', '/api/auctions', '/api/bot-shop', '/api/base', '/api/items', '/api/account-deletion'],
    rateLimit({ name: 'economy', limit: 30, windowSeconds: 10, by: 'user', methods: 'writes' }))
app.use('/api', rateLimit({ name: 'api-writes', limit: 120, windowSeconds: 60, by: 'user', methods: 'writes' }))
app.use('/api', rateLimit({ name: 'api-reads', limit: 600, windowSeconds: 60, by: 'user', methods: 'reads' }))
app.use('/auth', authLimit)

app.get('/api/site-version', async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    const { page } = request.query
    response.json({ version: await website.version(typeof page === 'string' ? page : undefined) })
})
app.use(changelogPages(projectRoot, website.sendPage))
app.use('/api/topgg/vote', votesRouter)
app.use('/api/status', statusRouter)
app.use('/api/client-errors', clientErrorsRouter)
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
app.use('/api/ops', requireDeveloper, express.json(), opsRouter)
app.use('/api/admin', adminRouter)
app.use('/api/profile-card-art', profileCardArtRouter)
app.use('/auth', authRouter)

app.get('/ops', async (request, response, next) => {
    if (await loadSession(request.headers.cookie)) { next(); return }
    response.setHeader('Cache-Control', 'no-store')
    response.redirect('/auth/discord?next=/ops')
}, requireDeveloper, async (_request, response) => {
    await website.sendPage(response, join(projectRoot, 'private', 'ops.html'))
})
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

    // The /auth limit already covers a callback under /auth; don't count those requests twice.
    if (callbackPath.startsWith('/auth/')) app.get(callbackPath, discordOAuthCallback)
    else app.get(callbackPath, authLimit, discordOAuthCallback)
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
    { paths: ['/status'], file: 'status.html', legacy: '/status' },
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
    { paths: ['/delete-account'], file: 'delete-account.html', guard: requireLogin, legacy: '/delete-account' },
    { paths: ['/privacy'], file: 'privacy.html', legacy: '/privacy' },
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
    console.error('Unhandled API error on %s %s:', request.method, request.path, error)
    const status = typeof error === 'object' && error !== null && 'status' in error
        && typeof error.status === 'number' && error.status >= 400 && error.status < 600
        ? error.status
        : 500
    if (status >= 500) {
        void recordOpsEvent({ source: 'api', kind: 'api_error', level: 'error', title: `${request.method} ${request.path.replace(/\/[^/]*\d[^/]*/g, '/:id')} failed`, body: describeError(error) })
    }
    response.status(status).json({ error: status >= 500 ? 'Internal server error' : 'Bad request' })
}
app.use(apiErrorHandler)

export default app
