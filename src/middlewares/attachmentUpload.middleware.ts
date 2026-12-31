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

/** The Resource Library also takes PowerPoint presentations. */
export const LIBRARY_FORMAT_MESSAGE = 'Unsupported file. Attach a PDF, photo or screenshot (JPG, PNG, HEIC), Word document or PowerPoint presentation.';
export const libraryFileAllowed = (file: { originalname: string; mimetype: string }) => attachmentAllowed(file) || (
  ['.ppt', '.pptx'].includes(path.extname(file.originalname || '').toLowerCase()) &&
  ['application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/octet-stream'].includes(file.mimetype));
export const libraryUpload = multer({
  storage,
  limits: { fileSize: maxUploadMb * 1024 * 1024, files: MAX_ATTACHMENTS },
  fileFilter: (_req, file, cb) => (libraryFileAllowed(file) ? cb(null, true) : cb(new AppError(400, LIBRARY_FORMAT_MESSAGE))),
});

/**
 * Teacher announcement attachments: PDF, photos/screenshots, Word/PowerPoint/
 * Excel documents and audio (MP3, M4A/AAC voice notes, WAV, OGG/Opus, WebM).
 * Multer enforces the largest per-file limit (audio); the controller applies
 * the tighter image/document limit once the kind is known.
 */
export const ANNOUNCEMENT_MAX_FILES = MAX_ATTACHMENTS;
export const ANNOUNCEMENT_FILE_MB = 20;
export const ANNOUNCEMENT_AUDIO_MB = 25;
export const ANNOUNCEMENT_FILE_FIELDS = ['files', 'files[]'];
export type AnnouncementFileKind = 'image' | 'pdf' | 'document' | 'audio';

const ANNOUNCEMENT_IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.heic', '.heif', '.webp'];
const ANNOUNCEMENT_DOC_EXT = ['.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx'];
const ANNOUNCEMENT_AUDIO_EXT = ['.mp3', '.m4a', '.aac', '.wav', '.ogg', '.oga', '.opus', '.webm', '.weba'];
const ANNOUNCEMENT_MIME_TYPES = [
  ...ATTACHMENT_MIME_TYPES,
  'image/webp',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'audio/mpeg', 'audio/mp3', 'audio/mpeg3', 'audio/x-mpeg-3',
  'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/aac', 'audio/x-aac', 'audio/aacp',
  'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave',
  'audio/ogg', 'audio/opus', 'audio/webm', 'video/webm',
];
export const ANNOUNCEMENT_FORMAT_MESSAGE = 'Unsupported file. Attach a PDF, photo or screenshot (JPG, PNG, HEIC), Word, PowerPoint or Excel document, or an audio file (MP3, M4A, WAV, OGG).';

export const announcementFileKind = (file: { originalname: string }): AnnouncementFileKind | null => {
  const ext = path.extname(file.originalname || '').toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (ANNOUNCEMENT_IMAGE_EXT.includes(ext)) return 'image';
  if (ANNOUNCEMENT_DOC_EXT.includes(ext)) return 'document';
  if (ANNOUNCEMENT_AUDIO_EXT.includes(ext)) return 'audio';
  return null;
};

export const announcementFileAllowed = (file: { originalname: string; mimetype: string }) => {
  const kind = announcementFileKind(file);
  if (!kind || !ANNOUNCEMENT_MIME_TYPES.includes((file.mimetype || '').toLowerCase())) return false;
  // A type that names a family must agree with the extension (no "image/png" .mp3).
  const mime = file.mimetype.toLowerCase();
  if (mime.startsWith('image/') && kind !== 'image') return false;
  if ((mime.startsWith('audio/') || mime.startsWith('video/')) && kind !== 'audio') return false;
  return true;
};

/** Per-kind size cap in bytes (images/documents 20 MB, audio 25 MB). */
export const announcementFileLimit = (kind: AnnouncementFileKind) =>
  (kind === 'audio' ? ANNOUNCEMENT_AUDIO_MB : ANNOUNCEMENT_FILE_MB) * 1024 * 1024;

export const announcementUpload = multer({
  storage,
  limits: { fileSize: Math.min(maxUploadMb, ANNOUNCEMENT_AUDIO_MB) * 1024 * 1024, files: ANNOUNCEMENT_MAX_FILES },
  fileFilter: (_req, file, cb) => {
    if (announcementFileAllowed(file)) return cb(null, true);
    cb(new AppError(400, ANNOUNCEMENT_FORMAT_MESSAGE));
  },
}).fields(ANNOUNCEMENT_FILE_FIELDS.map(name => ({ name, maxCount: ANNOUNCEMENT_MAX_FILES })));
