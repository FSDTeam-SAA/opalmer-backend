import { Router } from 'express'
import { authorizeRoles, protect } from '../middlewares/auth.middleware'
import { getMonitoredMessages, listMonitoredRooms } from '../controllers/chatMonitor.controller'

// Read-only: there are deliberately no write endpoints here.
const router = Router()
router.use(protect, authorizeRoles('admin', 'administrator'))
router.get('/rooms', listMonitoredRooms)
router.get('/rooms/:id/messages', getMonitoredMessages)

export default router
