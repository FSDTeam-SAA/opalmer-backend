import { Router } from 'express';
import { feedAnnouncements, feedHomeworkHelp, feedResources } from '../controllers/feed.controller';

// Student/parent feeds. Access (self / linked child / staff) is enforced in the controller.
const router = Router();
router.get('/announcements', feedAnnouncements);
router.get('/resources', feedResources);
router.get('/homework-help', feedHomeworkHelp);
export default router;
