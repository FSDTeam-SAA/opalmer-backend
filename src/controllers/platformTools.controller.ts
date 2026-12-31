import nodemailer from 'nodemailer';
import AppError from '../errors/AppError';
import catchAsync from '../utils/catchAsync';
import { objectId } from '../services/access.service';
import { planReset, planUsers, previewPlan, RESET_SCOPES, ResetScope, runPlan } from '../services/purge.service';
import { visionModel } from '../services/scanGrading.service';
import { Audit } from '../models/audit.model';
import School from '../models/school.model';
import { User } from '../models/user.model';
import { openai } from '../config/openai.config';
import config from '../config/config';

// Platform admin only (enforced by the router).

const readReset = async (body: any): Promise<{ scopes: ResetScope[]; schoolId?: string }> => {
  const scopes = body?.scopes;
  if (!Array.isArray(scopes) || !scopes.length || scopes.some((scope) => !RESET_SCOPES.includes(scope))) throw new AppError(400, 'Choose what to clear');
  if (!body.schoolId) return { scopes: [...new Set(scopes)] };
  const schoolId = objectId(body.schoolId, 'school ID');
  if (!await School.exists({ _id: schoolId })) throw new AppError(404, 'School not found');
  return { scopes: [...new Set(scopes)], schoolId };
};
const confirmPassword = async (req: any) => {
  const user: any = await User.findById(req.user._id).select('+password');
  if (typeof req.body?.password !== 'string' || !user || !await User.isPasswordMatched(req.body.password, user.password)) throw new AppError(403, 'Your password is not correct');
};

/** POST /platform/reset/preview { scopes, schoolId? } */
export const previewReset = catchAsync(async (req, res) => {
  const { scopes, schoolId } = await readReset(req.body);
  res.json({ success: true, data: await previewPlan(await planReset(scopes, schoolId)) });
});

/** POST /platform/reset { scopes, schoolId?, confirm: "RESET", password } */
export const runReset = catchAsync(async (req, res) => {
  const { scopes, schoolId } = await readReset(req.body);
  if (req.body.confirm !== 'RESET') throw new AppError(400, 'Type RESET to confirm');
  await confirmPassword(req);
  const deleted = await runPlan(await planReset(scopes, schoolId));
  await Audit.create({ actorId: req.user!._id, schoolId, action: 'admin.data-reset', resource: scopes.join(','), detail: deleted });
  res.json({ success: true, message: 'Selected data cleared', data: deleted });
});

/** GET /platform/users?q=&type=&schoolId=&page=&limit= : accounts that can be deleted here. */
export const listPlatformUsers = catchAsync(async (req, res) => {
  const filter: any = { role: 'user' };
  if (req.query.type) {
    if (!['teacher', 'parent', 'student'].includes(String(req.query.type))) throw new AppError(400, 'Choose a valid account type');
    filter.type = String(req.query.type);
  }
  if (req.query.schoolId) filter.schoolId = objectId(req.query.schoolId, 'school ID');
  const q = String(req.query.q ?? '').trim().slice(0, 100);
  if (q) {
    const match = { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    filter.$or = [{ username: match }, { Id: match }, { email: match }];
  }
  const limit = Math.min(100, Math.max(1, Math.trunc(Number(req.query.limit)) || 20));
  const total = await User.countDocuments(filter);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(totalPages, Math.max(1, Math.trunc(Number(req.query.page)) || 1));
  const rows: any[] = await User.find(filter).select('username Id email type state schoolId').sort({ username: 1, _id: 1 }).skip((page - 1) * limit).limit(limit).populate('schoolId', 'name').lean();
  res.json({ success: true, meta: { page, limit, total, totalPages }, data: rows.map((row) => ({ _id: row._id, name: row.username, Id: row.Id, email: row.email ?? '', type: row.type, state: row.state, school: row.schoolId?.name ?? '' })) });
});

const requestedUsers = async (raw: unknown) => {
  if (!Array.isArray(raw) || !raw.length || raw.length > 100) throw new AppError(400, 'Choose 1 to 100 accounts');
  const ids = [...new Set(raw.map((id) => objectId(id, 'user ID')))];
  // Admin and administrator accounts are managed from their own page.
  if (await User.countDocuments({ _id: { $in: ids }, role: 'user' }) !== ids.length) throw new AppError(404, 'Some accounts were not found or cannot be deleted here');
  return ids;
};
/** POST /platform/users/delete-preview { ids } */
export const previewUserDeletion = catchAsync(async (req, res) => {
  res.json({ success: true, data: await previewPlan(await planUsers(new Map(), await requestedUsers(req.body?.ids))) });
});
/** POST /platform/users/delete { ids, confirm: "DELETE" } : accounts with all of their records. */
export const deleteUsersWithData = catchAsync(async (req, res) => {
  const ids = await requestedUsers(req.body?.ids);
  if (req.body.confirm !== 'DELETE') throw new AppError(400, 'Type DELETE to confirm');
  const deleted = await runPlan(await planUsers(new Map(), ids));
  await Audit.create({ actorId: req.user!._id, action: 'admin.users.delete-with-data', resource: ids.join(','), detail: deleted });
  res.json({ success: true, message: `${ids.length} account${ids.length === 1 ? '' : 's'} deleted`, data: deleted });
});

type ServiceStatus = { key: string; label: string; ok: boolean; message: string; affects: string };
const openAiStatus = async (): Promise<Pick<ServiceStatus, 'ok' | 'message'>> => {
  if (!process.env.OPENAI_API_KEY) return { ok: false, message: 'No OpenAI key is set on the server.' };
  try {
    // Free call: checks the key and that the grading model is available to it.
    await openai.models.retrieve(visionModel(), { timeout: 10_000, maxRetries: 0 });
    return { ok: true, message: 'The key works. Remaining credit is shown only in the OpenAI account.' };
  } catch (error: any) {
    if (error?.status === 401) return { ok: false, message: 'OpenAI rejected the key. A new key is needed.' };
    if (error?.status === 403 || error?.status === 404) return { ok: false, message: `This key cannot use the ${visionModel()} model needed for scan grading.` };
    if (error?.status === 429) return { ok: false, message: 'The OpenAI account is out of credit or over its limit.' };
    return { ok: false, message: 'OpenAI could not be reached. Try again shortly.' };
  }
};
const googleStatus = async (): Promise<Pick<ServiceStatus, 'ok' | 'message'>> => {
  const key = process.env.GOOGLE_TRANSLATE_API_KEY?.trim();
  if (!key) return { ok: false, message: 'Not set. Translation uses OpenAI instead, with lower accuracy for less common languages.' };
  try {
    const response = await fetch('https://translation.googleapis.com/language/translate/v2/languages', { headers: { 'X-Goog-Api-Key': key }, signal: AbortSignal.timeout(10_000) });
    return response.ok ? { ok: true, message: 'The key works.' } : { ok: false, message: 'Google rejected the key, or the Cloud Translation API is not enabled for it.' };
  } catch { return { ok: false, message: 'Google could not be reached. Try again shortly.' }; }
};
const emailStatus = async (): Promise<Pick<ServiceStatus, 'ok' | 'message'>> => {
  if (!process.env.EMAIL_ADDRESS || !process.env.EMAIL_PASSWORD) return { ok: false, message: 'No email account is set on the server.' };
  const port = Number(process.env.SMTP_PORT || 587);
  try {
    await nodemailer.createTransport({ host: process.env.SMTP_HOST || 'smtp.gmail.com', port, secure: port === 465, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 10_000,
      auth: { user: process.env.EMAIL_ADDRESS, pass: process.env.EMAIL_PASSWORD } }).verify();
    return { ok: true, message: 'The server can sign in to the email account.' };
  } catch { return { ok: false, message: 'The server could not sign in to the email account. Check its address and app password.' }; }
};

/** GET /platform/status : live check of the outside services features depend on. */
export const serviceStatus = catchAsync(async (_req, res) => {
  const [ai, google, email] = await Promise.all([openAiStatus(), googleStatus(), emailStatus()]);
  const storage = Boolean(config.cloudinary.cloudName && config.cloudinary.apiKey && config.cloudinary.apiSecret);
  const data: ServiceStatus[] = [
    { key: 'openai', label: 'AI (OpenAI)', ...ai, affects: 'Homework AI, scan grading, AI assessments, and translation when Google is not set' },
    { key: 'google', label: 'Google Translation', ...google, affects: 'Message and announcement translation' },
    { key: 'email', label: 'Email', ...email, affects: 'Forgot password, parent invitations and sign-in codes' },
    { key: 'storage', label: 'File storage', ok: storage, message: storage ? 'Configured.' : 'File storage is not configured.', affects: 'Photos, PDFs, documents and voice notes' },
  ];
  res.json({ success: true, data });
});
