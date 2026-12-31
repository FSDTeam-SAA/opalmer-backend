import { Router } from 'express';
import { authorizeRoles } from '../middlewares/auth.middleware';
import { deleteManagedClasses, listManagedClasses, managedClassDetail, managedClassOptions, previewClassDeletion, updateManagedClass } from '../controllers/classAdmin.controller';

const router = Router();
router.use(authorizeRoles('admin', 'administrator'));
router.get('/', listManagedClasses);
router.post('/delete-preview', previewClassDeletion);
router.post('/delete', deleteManagedClasses);
router.get('/:id/options', managedClassOptions);
router.get('/:id', managedClassDetail);
router.patch('/:id', updateManagedClass);
export default router;
