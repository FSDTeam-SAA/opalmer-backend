import { resourceAccess } from "../middlewares/resourceAccess.middleware";
import express from 'express'
import {
  protect,
  authorizeRoles,
  authorizeTypes,
} from '../middlewares/auth.middleware'

import {
  createLearningTip,
  getLearningTipsByAdmin,
  getLearningTipsBySchool,
  getLearningTipsByParent,
  getSingleLearningTip,
  updateLearningTip,
  deleteLearningTip,
} from '../controllers/learningTip.controller'
import { attachmentUpload } from '../middlewares/attachmentUpload.middleware'
import { MAX_ATTACHMENTS } from '../services/resourceContent.service'

const router = express.Router()

// JSON or multipart: `files` (PDF, JPG/PNG/HEIC, DOC/DOCX; max 10) and an optional cover `image`.
const tipFiles = attachmentUpload.fields([
  { name: 'files', maxCount: MAX_ATTACHMENTS },
  { name: 'image', maxCount: 1 },
])

// Cheap sign-in and role check BEFORE multer writes anything to disk:
// teachers, administrators and admins (authorizeTypes lets both admin roles
// through). resourceAccess keeps the school/ownership checks after the upload;
// its own `protect` call is a no-op once req.user is set.
const tipWriters = [protect, authorizeTypes('teacher')]

// Create
// Create: teachers (own school), administrators and admins. Parents/students only read.
router.post('/', ...tipWriters, tipFiles, resourceAccess("learning-tips"), createLearningTip)

// Get by adminId (paginated)
router.get('/by-admin', resourceAccess("learning-tips"), getLearningTipsByAdmin)

// Get by schoolId
router.get('/by-school', resourceAccess("learning-tips"), getLearningTipsBySchool)

// Get tips aggregated across all schools for the authenticated parent's children
router.get(
  '/by-parent/me',
  protect,
  authorizeTypes('parent'),
  resourceAccess("learning-tips"), getLearningTipsByParent
)

// Single
router.get('/:id', resourceAccess("learning-tips"), getSingleLearningTip)

// Update
router.patch('/:id', ...tipWriters, tipFiles, resourceAccess("learning-tips"), updateLearningTip)

// Delete
router.delete('/:id', resourceAccess("learning-tips"), deleteLearningTip)

export default router
