import { Router } from 'express';
import { authorizeRoles, authorizeTypes } from '../middlewares/auth.middleware';
import { libraryUpload } from '../middlewares/attachmentUpload.middleware';
import { rateLimit } from '../middlewares/rateLimit.middleware';
import { MAX_ATTACHMENTS } from '../services/resourceContent.service';
import {
  bulkLibrary, checkLibraryLinks, createLibraryResource, deleteLibraryResource, getLibraryResource, importLibraryCsv, libraryFacets,
  deleteStandards, importStandardsCsv, libraryStandards, libraryTemplate, listLibrary, manageLibrary, recommendedLibrary, savedLibrary, saveResource,
  standardsSummary, standardsTemplate, suggestLibrary, unsaveResource, updateLibraryResource,
} from '../controllers/library.controller';

const router = Router();
const staff = authorizeTypes('teacher');
const admin = authorizeRoles('admin');
const files = libraryUpload.fields([{ name: 'files', maxCount: MAX_ATTACHMENTS }]);

router.get('/', listLibrary);
router.get('/facets', libraryFacets);
router.get('/recommended', recommendedLibrary);
router.get('/saved', savedLibrary);
router.get('/standards', libraryStandards);
router.get('/standards/summary', admin, standardsSummary);
router.get('/standards/template', admin, standardsTemplate);
router.post('/standards/import', admin, importStandardsCsv);
router.delete('/standards/:framework', admin, deleteStandards);
router.get('/manage', staff, manageLibrary);
router.get('/template', admin, libraryTemplate);
router.post('/suggest', staff, suggestLibrary);
router.post('/bulk', admin, bulkLibrary);
router.post('/import', admin, importLibraryCsv);
router.post('/check-links', admin, rateLimit(30), checkLibraryLinks);
router.post('/', staff, files, createLibraryResource);
router.get('/:id', getLibraryResource);
router.put('/:id/save', saveResource);
router.delete('/:id/save', unsaveResource);
router.patch('/:id', staff, files, updateLibraryResource);
router.delete('/:id', staff, deleteLibraryResource);
export default router;
