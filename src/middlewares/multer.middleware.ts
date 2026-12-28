import multer from 'multer'
import path from 'path'
import fs from 'node:fs'
import AppError from '../errors/AppError'

export const maxUploadMb = Number.isFinite(Number(process.env.MAX_UPLOAD_MB)) && Number(process.env.MAX_UPLOAD_MB) > 0
  ? Number(process.env.MAX_UPLOAD_MB) : 100;

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const destination = path.join(__dirname, '../../uploads'); fs.mkdirSync(destination, { recursive: true }); cb(null, destination)
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9)
    cb(
      null,
      file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname)
    )
  },
})

export const profileUpload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (/^\.(jpe?g|png)$/i.test(path.extname(file.originalname)) && ['image/jpeg', 'image/png', 'application/octet-stream'].includes(file.mimetype)) return cb(null, true);
    cb(new AppError(400, 'Choose a JPG or PNG profile photo under 5 MB'));
  },
});

// Shared attachment filter (assignments, homework, submissions, lessons, ...).
// HEIC/HEIF are iPhone photos and screenshots.
const uploadMimeTypes = /jpeg|jpg|png|heic|heif|pdf|msword|powerpoint|doc|ppt|mp4|webm|quicktime|mov|mpeg|mp3|m4a|wav|ogg|octet-stream|officedocument/
const uploadExtensions = /^\.(jpe?g|png|heic|heif|pdf|docx?|pptx?|mp4|webm|mov|mp3|m4a|wav|ogg)$/

export const uploadAllowed = (file: { originalname: string; mimetype: string }) =>
  uploadMimeTypes.test(file.mimetype) && uploadExtensions.test(path.extname(file.originalname).toLowerCase())

export const upload = multer({
  storage: storage,
  limits: { fileSize: maxUploadMb * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (uploadAllowed(file)) {
      return cb(null, true)
    }
    cb(new AppError(400, 'Unsupported attachment format. Choose a PDF, JPG, PNG, HEIC, Word, PowerPoint, video or audio file.'))
  },
})

// Photo of a paper answer sheet for POST /grading/scan (≤10 MB, JPEG/PNG/HEIC).
export const scanUpload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = /^\.(jpe?g|png|heic|heif)$/i.test(path.extname(file.originalname));
    const mime = ['image/jpeg', 'image/jpg', 'image/png', 'image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence', 'application/octet-stream'].includes(file.mimetype);
    if (ext && mime) return cb(null, true);
    cb(new AppError(400, 'Choose a JPG, PNG or HEIC photo of the answer sheet (up to 10 MB)'));
  },
});
