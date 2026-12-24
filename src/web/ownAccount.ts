import type { RequestHandler } from 'express'
import { loadSession } from './auth.js'

export const ownAccountUpdate: RequestHandler = async (request, response, next) => {
    try {
        response.setHeader('Cache-Control', 'no-store')
        const user = await loadSession(request.headers.cookie)
        if (!user) {
            response.status(401).json({ error: 'Login required' })
            return
        }
        if (!request.is('application/json') || request.get('X-Requested-With') !== 'XMLHttpRequest') {
            response.status(400).json({ error: 'Invalid request' })
            return
        }
        response.locals.userId = user.id
        response.locals.username = user.username
        next()
    } catch (error) {
        next(error)
    }
}
