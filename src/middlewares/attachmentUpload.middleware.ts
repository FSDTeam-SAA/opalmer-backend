import multer from 'multer';
import path from 'path';
import fs from 'node:fs';
import AppError from '../errors/AppError';
import { maxUploadMb } from './multer.middleware';
import { MAX_ATTACHMENTS } from '../services/resourceContent.service';

/**
 * Attachments for Assessments, Learning Tips and Homework Help:
 * PDF, photos/screenshots (JPG, PNG, HEIC) and Word (DOC, DOCX).
 * A cover image field (`image`) accepts photos only.
 */
export const ATTACHMENT_EXTENSIONS = ['.pdf', '.jpg', '.jpeg', '.png', '.heic', '.heif', '.doc', '.docx'];
export const ATTACHMENT_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/heic',
  'image/heif',
  'image/heic-sequence',
  'image/heif-sequence',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  // Some phones/pickers send a generic type; the extension check still applies.
  'application/octet-stream',
];
const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.heic', '.heif', '.webp'];
const IMAGE_FIELDS = ['image', 'cover'];
export const ATTACHMENT_FORMAT_MESSAGE = 'Unsupported file. Attach a PDF, photo or screenshot (JPG, PNG, HEIC) or Word document (DOC, DOCX).';

export const attachmentAllowed = (file: { originalname: string; mimetype: string; fieldname?: string }) => {
  const ext = path.extname(file.originalname || '').toLowerCase();
  if (IMAGE_FIELDS.includes(file.fieldname ?? '')) {
    return IMAGE_EXTENSIONS.includes(ext) && (file.mimetype.startsWith('image/') || file.mimetype === 'application/octet-stream');
  }
  return ATTACHMENT_EXTENSIONS.includes(ext) && ATTACHMENT_MIME_TYPES.includes(file.mimetype);
};

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const destination = path.join(__dirname, '../../uploads');
    fs.mkdirSync(destination, { recursive: true });
    cb(null, destination);
  },
  filename: (_req, file, cb) => {
    cb(null, `${file.fieldname}-${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(file.originalname).toLowerCase()}`);
  },
});

export const attachmentUpload = multer({
  storage,
  limits: { fileSize: maxUploadMb * 1024 * 1024, files: MAX_ATTACHMENTS + 1 },
  fileFilter: (_req, file, cb) => {
    if (attachmentAllowed(file)) return cb(null, true);
    cb(new AppError(400, IMAGE_FIELDS.includes(file.fieldname) ? 'Choose a JPG, PNG or HEIC cover image.' : ATTACHMENT_FORMAT_MESSAGE));
  },
});
