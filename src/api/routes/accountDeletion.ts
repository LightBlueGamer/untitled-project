import { json, Router, type ErrorRequestHandler } from 'express'
import { loadSession } from '../../web/auth.js'
import { ownAccountUpdate } from '../../web/ownAccount.js'
import {
    AccountDeletionError, cancelDeletion, deletionBlockers, deletionReasons, getDeletionRequest, requestDeletion, type DeletionReason,
} from '../../game/players/accountDeletion.js'

const router = Router()
const maxNoteLength = 500

const isReason = (value: unknown): value is DeletionReason => deletionReasons.some(reason => reason === value)

router.get('/', async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    const user = await loadSession(request.headers.cookie)
    if (!user) {
        response.status(401).json({ error: 'Login required' })
        return
    }
    const [deletion, blockers] = await Promise.all([getDeletionRequest(user.id), deletionBlockers(user.id)])
    response.json({ request: deletion, blockers })
})

router.post('/', ownAccountUpdate, json({ limit: '8kb' }), async (request, response) => {
    const { reason, note, understood, confirmation }: Record<string, unknown> = request.body ?? {}
    if (understood !== true || confirmation !== 'DELETE') {
        response.status(400).json({ error: 'Tick the box and type DELETE to confirm.' })
        return
    }
    if (reason !== null && reason !== undefined && !isReason(reason)) {
        response.status(400).json({ error: 'Choose a reason from the list.' })
        return
    }
    if (note !== null && note !== undefined && (typeof note !== 'string' || Array.from(note).length > maxNoteLength)) {
        response.status(400).json({ error: `The note can be at most ${maxNoteLength} characters.` })
        return
    }
    await requestDeletion(response.locals.userId, reason ?? null, typeof note === 'string' ? note.trim() || null : null)
    response.status(201).json({ request: await getDeletionRequest(response.locals.userId) })
})

router.delete('/', ownAccountUpdate, async (_request, response) => {
    await cancelDeletion(response.locals.userId)
    response.json({ ok: true })
})

const handleError: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
    if (error instanceof AccountDeletionError) {
        response.status(error.status).json({ error: error.message })
        return
    }
    console.error('Account deletion request failed:', error)
    response.status(500).json({ error: 'Something went wrong. Please try again.' })
}
router.use(handleError)

export default router
