import { Router } from 'express';
import { authorizeTypes } from '../middlewares/auth.middleware';
import { upload } from '../middlewares/multer.middleware';
import { announcementUpload } from '../middlewares/attachmentUpload.middleware';
import { createAnnouncement, createResource, listAnnouncements, listHomeworkHelp, listResources, retryAnnouncement, teacherActivity, teacherHome } from '../controllers/teacherTools.controller';
import { classReport } from '../controllers/reports.controller';

const router = Router();
// Parent/student reads enforce assignment audience and enrollment in the controller.
router.get('/homework/:homeworkId/help', listHomeworkHelp);
router.use(authorizeTypes('teacher'));
router.get('/activity', teacherActivity);
router.get('/home', teacherHome);
router.get('/reports/class/:classId', classReport);
router.get('/resources', listResources);
router.post('/resources', upload.single('file'), createResource);
router.get('/announcements', listAnnouncements);
// protect (routes/index) and the teacher check above run before multer parses files.
router.post('/announcements', announcementUpload, createAnnouncement);
router.post('/announcements/:id/retry', retryAnnouncement);
export default router;
