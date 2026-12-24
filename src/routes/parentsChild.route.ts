import { inviteGuardian } from "../controllers/guardianInvitation.controller";
import { authorizeRoles } from "../middlewares/auth.middleware";
import { resourceAccess } from "../middlewares/resourceAccess.middleware";
import express from 'express'
import { rateLimit } from "../middlewares/rateLimit.middleware";
import {
  createParentsChild,
  deleteParentsChild,
  getChildrenByParentId,
  getParentsByChildId,
} from '../controllers/parentsChild.controller'
import { authorizeTypes, protect } from '../middlewares/auth.middleware'
import { getChildSummary } from '../controllers/gradebook.controller'

const router = express.Router()
router.post("/invitations", protect, authorizeRoles("admin", "administrator"), inviteGuardian)

// Linking checks a secret code: keep guesses slow.
router.post('/', rateLimit(20, 15 * 60_000), protect, authorizeTypes('parent'), resourceAccess("parent/child"), createParentsChild)
router.delete('/:id', protect, authorizeTypes('parent'), resourceAccess("parent/child"), deleteParentsChild)
router.get('/summary', protect, authorizeTypes('parent'), resourceAccess("parent/child"), getChildSummary)
router.get('/parent/:parentId', protect, authorizeTypes('parent'), resourceAccess("parent/child"), getChildrenByParentId)
router.get(
  '/child/:childId',
  protect,
  authorizeTypes('teacher', 'parent', 'student'),
  resourceAccess("parent/child"), getParentsByChildId
)

export default router
