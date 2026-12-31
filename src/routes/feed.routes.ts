import { Router } from 'express';
import {
  createHomeworkHelpPost,
  deleteHomeworkHelpPost,
  feedAnnouncements,
  feedHomeworkHelp,
  feedResources,
  listHomeworkHelpPosts,
  translateAnnouncements,
  updateHomeworkHelpPost,
} from '../controllers/feed.controller';
import { authorizeTypes } from '../middlewares/auth.middleware';
import { rateLimit } from '../middlewares/rateLimit.middleware';
import { attachmentUpload } from '../middlewares/attachmentUpload.middleware';
import { MAX_ATTACHMENTS } from '../services/resourceContent.service';

// Student/parent feeds. Access (self / linked child / staff) is enforced in the controller.
const router = Router();
router.get('/announcements', feedAnnouncements);
router.post('/announcements/translate', rateLimit(60), translateAnnouncements);
router.get('/resources', feedResources);
router.get('/homework-help', feedHomeworkHelp);

// Homework Help authoring: teachers, administrators and admins only
// (authorizeTypes lets administrators/admins through). Parents and students only read.
const helpFiles = attachmentUpload.fields([{ name: 'files', maxCount: MAX_ATTACHMENTS }]);
router.get('/homework-help/manage', authorizeTypes('teacher'), listHomeworkHelpPosts);
router.post('/homework-help', authorizeTypes('teacher'), helpFiles, createHomeworkHelpPost);
router.patch('/homework-help/:id', authorizeTypes('teacher'), helpFiles, updateHomeworkHelpPost);
router.delete('/homework-help/:id', authorizeTypes('teacher'), deleteHomeworkHelpPost);
export default router;
