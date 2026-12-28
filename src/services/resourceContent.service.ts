import fs from 'node:fs';
import { Schema } from 'mongoose';
import AppError from '../errors/AppError';
import { uploadToCloudinary } from '../utils/cloudinary';

/**
 * Shared shapes for teacher-authored content that carries files and links:
 * assessment attachments, Learning Tips and Homework Help posts.
 */
export const MAX_ATTACHMENTS = 10;
export const MAX_LINKS = 20;

export type Attachment = { url: string; public_id: string; filename: string; mimeType: string };
export type ResourceLink = { url: string; title: string; kind: 'youtube' | 'link' };

export const attachmentSchema = new Schema<Attachment>(
  {
    url: { type: String, required: true },
    public_id: { type: String, default: '' },
    filename: { type: String, default: '', maxlength: 300 },
    mimeType: { type: String, default: '', maxlength: 200 },
  },
  { _id: false },
);

export const linkSchema = new Schema<ResourceLink>(
  {
    url: { type: String, required: true, maxlength: 2000, match: /^https?:\/\//i },
    title: { type: String, default: '', maxlength: 200 },
    kind: { type: String, enum: ['youtube', 'link'], default: 'link' },
  },
  { _id: false },
);

export const attachmentsField = (label = 'files') => ({
  type: [attachmentSchema],
  default: [],
  validate: {
    validator: (value: unknown[]) => !value || value.length <= MAX_ATTACHMENTS,
    message: `Attach at most ${MAX_ATTACHMENTS} ${label}`,
  },
});

export const linksField = () => ({
  type: [linkSchema],
  default: [],
  validate: {
    validator: (value: unknown[]) => !value || value.length <= MAX_LINKS,
    message: `Add at most ${MAX_LINKS} links`,
  },
});

const YOUTUBE_HOST = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i;
export const isYoutubeUrl = (value: string) => {
  try { return YOUTUBE_HOST.test(new URL(value).hostname); } catch { return false; }
};

/** Multipart fields arrive as strings; JSON bodies arrive as values. */
export const parseJsonField = (raw: unknown): unknown => {
  if (typeof raw !== 'string') return raw;
  const text = raw.trim();
  if (!text) return undefined;
  if (!/^[[{"]/.test(text)) return raw;
  try { return JSON.parse(text); } catch { throw new AppError(400, 'Some fields could not be read. Please try again.'); }
};

/**
 * `links` as an array of `{url,title?}` (or plain URL strings), possibly JSON
 * encoded. Only http/https links are kept; YouTube links get kind "youtube".
 * Returns undefined when the field was not sent, so updates leave it alone.
 */
export const parseLinks = (raw: unknown): ResourceLink[] | undefined => {
  if (raw === undefined || raw === null) return undefined;
  let value = parseJsonField(raw);
  if (value === undefined) return [];
  if (!Array.isArray(value)) value = [value];
  const links = (value as unknown[]).map((item) => {
    const entry = typeof item === 'string' ? { url: item } : (item as any);
    const url = typeof entry?.url === 'string' ? entry.url.trim() : '';
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new AppError(400, `Enter a valid link starting with http:// or https:// (${url || 'empty'})`); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || url.length > 2000) {
      throw new AppError(400, 'Links must start with http:// or https://');
    }
    const title = typeof entry.title === 'string' ? entry.title.trim().slice(0, 200) : '';
    return { url: parsed.href, title, kind: isYoutubeUrl(parsed.href) ? 'youtube' : 'link' } as ResourceLink;
  });
  if (links.length > MAX_LINKS) throw new AppError(400, `Add at most ${MAX_LINKS} links`);
  return links;
};

/** A list of attachment identifiers (public_id or url) to remove. */
export const parseIdList = (raw: unknown): string[] => {
  if (raw === undefined || raw === null || raw === '') return [];
  const value = parseJsonField(raw);
  const list = Array.isArray(value) ? value : [value];
  return list.map((item) => (typeof item === 'string' ? item : (item as any)?.public_id ?? (item as any)?.url))
    .filter((item): item is string => typeof item === 'string' && item.length > 0);
};

/** Optional date; undefined when not sent, 400 when unreadable. */
export const parseDateField = (raw: unknown, label = 'date'): Date | undefined => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const date = new Date(String(raw));
  if (Number.isNaN(date.getTime())) throw new AppError(400, `Enter a valid ${label}`);
  return date;
};

export const requiredTitle = (raw: unknown, max = 200): string => {
  if (typeof raw !== 'string' || !raw.trim()) throw new AppError(400, 'Enter a title');
  const text = raw.trim();
  if (text.length > max) throw new AppError(400, `Title can be at most ${max} characters`);
  return text;
};

export const optionalText =(raw: unknown, label: string, max: number): string | undefined => {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') throw new AppError(400, `Enter ${label} as text`);
  const text = raw.trim();
  if (text.length > max) throw new AppError(400, `${label} can be at most ${max} characters`);
  return text;
};

/** Files uploaded under any of the given multipart field names. */
export const uploadedFiles = (req: any, ...fields: string[]): Express.Multer.File[] => {
  const files = req.files;
  if (!files) return [];
  if (Array.isArray(files)) return files.filter((file) => fields.includes(file.fieldname));
  return fields.flatMap((field) => files[field] ?? []);
};

/** Uploads each file to Cloudinary. Any failure fails the request (the upload tracker rolls back earlier ones). */
export const uploadAttachments = async (files: Express.Multer.File[]): Promise<Attachment[]> => {
  const saved: Attachment[] = [];
  try {
    for (const file of files) {
      const uploaded = await uploadToCloudinary(file.path);
      if (!uploaded) throw new AppError(502, `Could not upload ${file.originalname}. Please retry.`);
      saved.push({ url: uploaded.secure_url, public_id: uploaded.public_id, filename: file.originalname, mimeType: file.mimetype });
    }
    return saved;
  } catch (error) {
    discardTempFiles(files);
    throw error;
  }
};

/** Removes multer temp files that were never sent to Cloudinary. */
export const discardTempFiles = (files: Express.Multer.File[]) => {
  for (const file of files) {
    try { if (file.path && fs.existsSync(file.path)) fs.unlinkSync(file.path); } catch { /* already gone */ }
  }
};

/** Keeps current attachments minus the removed ones, then appends new uploads. */
export const mergeAttachments = (current: Attachment[] | undefined, remove: string[], added: Attachment[]): Attachment[] => {
  const kept = (current ?? []).filter((item) => !remove.includes(item.public_id) && !remove.includes(item.url));
  const merged = [...kept, ...added];
  if (merged.length > MAX_ATTACHMENTS) throw new AppError(400, `Attach at most ${MAX_ATTACHMENTS} files`);
  return merged;
};
