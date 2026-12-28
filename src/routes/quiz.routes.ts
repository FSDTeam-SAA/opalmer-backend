import { resourceAccess } from "../middlewares/resourceAccess.middleware";
import { Router } from 'express'
import {
  createQuiz,
  updateQuiz,
  getAllQuizzes,
  getQuizzesByClass,
  deleteQuiz,
  getQuizzesByTeacher,
  getQuizzesForStudent,
} from '../controllers/quiz.controller'
import { authorizeRoles, authorizeTypes, protect } from '../middlewares/auth.middleware'
import { attachmentUpload } from '../middlewares/attachmentUpload.middleware'
import { MAX_ATTACHMENTS } from '../services/resourceContent.service'

const router = Router()

// Cover image plus up to 10 attachments (PDF, JPG/PNG/HEIC, DOC/DOCX).
const quizFiles = attachmentUpload.fields([
  { name: 'image', maxCount: 1 },
  { name: 'attachments', maxCount: MAX_ATTACHMENTS },
])

// Cheap sign-in and role check BEFORE multer writes anything to disk: only
// teachers (role 'user', type 'teacher') and school administrators may write
// assessments (Admin needs a teacher account, see resourceAccess).
// resourceAccess still runs after the upload for the class/ownership checks;
// its own `protect` call is a no-op once req.user is set.
const quizWriters = [protect, authorizeTypes('teacher'), authorizeRoles('user', 'administrator')]

router.post('/', ...quizWriters, quizFiles, resourceAccess("quizzes"), createQuiz)
router.put('/:quizId', ...quizWriters, quizFiles, resourceAccess("quizzes"), updateQuiz)
router.get('/', resourceAccess("quizzes"), getAllQuizzes)
router.get('/student/:studentId', protect, authorizeTypes('student'), resourceAccess("quizzes"), getQuizzesForStudent)
// Get quizzes by classId
router.get('/class/:classId', resourceAccess("quizzes"), getQuizzesByClass)
router.get('/teacher/:teacherId', resourceAccess("quizzes"), getQuizzesByTeacher)
router.delete('/:quizId', resourceAccess("quizzes"), deleteQuiz)

export default router
