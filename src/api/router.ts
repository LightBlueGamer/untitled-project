import { Router } from 'express'
import playerRouter from './routes/player.js'
import skillsRouter from './routes/skills.js'
import companionsRouter from './routes/companions.js'
import homeRouter from './routes/home.js'
import itemsRouter from './routes/items.js'
import auctionsRouter from './routes/auctions.js'
import botShopRouter from './routes/botShop.js'
import equipmentRouter from './routes/equipment.js'
import teamsRouter from './routes/teams.js'
import battlesRouter from './routes/battles.js'
import duelsRouter from './routes/duels.js'
import tradesRouter from './routes/trades.js'
import baseRouter from './routes/base.js'
import creditsRouter from './routes/credits.js'
import notificationsRouter from './routes/notifications.js'
import accountDeletionRouter from './routes/accountDeletion.js'

const router = Router()

router.get('/', (_request, response) => {
    response.json({ message: 'API is running' })
})

router.use('/home', homeRouter)
router.use('/players', playerRouter)
router.use('/skills', skillsRouter)
router.use('/companions', companionsRouter)
router.use('/items', itemsRouter)
router.use('/auctions', auctionsRouter)
router.use('/bot-shop', botShopRouter)
router.use('/equipment', equipmentRouter)
router.use('/teams', teamsRouter)
router.use('/battles', battlesRouter)
router.use('/duels', duelsRouter)
router.use('/trades', tradesRouter)
router.use('/base', baseRouter)
router.use('/credits', creditsRouter)
router.use('/notifications', notificationsRouter)
router.use('/account-deletion', accountDeletionRouter)

export default router
