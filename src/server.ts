import app from './app.js'
import { listen } from './web/listen.js'
import { restoreLobbies, startLobbyLoop, stopLobbyLoop } from './api/lobbies.js'
import { disconnect, initDatabase, initRedis } from './core/database.js'
import { tickAuctions } from './game/economy/auctionStorage.js'
import { tickBotShop } from './game/economy/botShop.js'
import { recoverHouseLearns, tickHouseLearns } from './game/casino/houseLearnsStorage.js'
import { tickCompanionDuels } from './game/companions/companionDuelStorage.js'
import { tickTrades } from './game/economy/tradeStorage.js'
import { tickBaseBreeding, tickBaseIncome } from './game/base/baseStorage.js'
import { tickNotificationPush, tickNotificationTimers } from './game/players/notifications.js'
import { sampleItemPrices } from './game/items/itemPriceHistory.js'
import { tickDailyWorth } from './game/players/weeklyRecap.js'
import { maintainItemProbabilities } from './game/items/itemProbabilityBlocks.js'
import { describeError, pruneOpsEvents, recordOpsEvent, tickOpsPush } from './core/opsEvents.js'
import { checkBackupWatchdog, tickStatusMonitor } from './core/statusMonitor.js'
import { tickCasinoCashback } from './game/casino/cashback.js'
import { tickAccountDeletions } from './game/players/deleteAccount.js'

const port = Number(process.env.PORT) || 3000

/** Runs a maintenance task on an interval, skipping a run while the previous one is still going. */
function every(ms: number, label: string, task: () => Promise<unknown>): void {
    let running = false
    setInterval(() => {
        if (running) return
        running = true
        void task().catch(error => {
            console.error(`${label} failed:`, error)
            void recordOpsEvent({ source: 'api', kind: 'job_error', level: 'error', title: `${label} failed`, body: describeError(error) })
        })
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
    await tickCasinoCashback().catch(error => console.error('Casino cashback failed:', error))
    await sampleItemPrices()
    await tickStatusMonitor().catch(error => console.error('Status monitor failed:', error))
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
    every(30 * 60_000, 'Item statistics maintenance', () => maintainItemProbabilities())
    every(5 * 60_000, 'Net worth and weekly recaps', tickDailyWorth)
    every(5_000, 'Ops alerts', tickOpsPush)
    every(60 * 60_000, 'Ops event cleanup', pruneOpsEvents)
    every(60_000, 'Status monitor', () => tickStatusMonitor())
    every(10 * 60_000, 'Backup watchdog', () => checkBackupWatchdog())
    every(5 * 60_000, 'Casino cashback', () => tickCasinoCashback())
    every(60_000, 'Account deletion', tickAccountDeletions)

    const server = await listen(app, port)
    console.log(`Server listening on http://localhost:${port}`)
    void recordOpsEvent({ source: 'api', kind: 'api_start', title: 'API started' })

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

void startServer().catch(async (error: unknown) => {
    console.error('Failed to start server:', error)
    await recordOpsEvent({ source: 'api', kind: 'startup_failed', level: 'error', title: 'API failed to start', body: describeError(error) })
    process.exit(1)
})
