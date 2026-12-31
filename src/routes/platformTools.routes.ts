import { Router } from 'express';
import { authorizeRoles } from '../middlewares/auth.middleware';
import { rateLimit } from '../middlewares/rateLimit.middleware';
import { deleteUsersWithData, listPlatformUsers, previewReset, previewUserDeletion, runReset, serviceStatus } from '../controllers/platformTools.controller';

const router = Router();
router.use(authorizeRoles('admin'));
router.get('/status', rateLimit(20), serviceStatus);
router.post('/reset/preview', previewReset);
// Limited because it checks a password.
router.post('/reset', rateLimit(10, 15 * 60_000), runReset);
router.get('/users', listPlatformUsers);
router.post('/users/delete-preview', previewUserDeletion);
router.post('/users/delete', deleteUsersWithData);
export default router;
