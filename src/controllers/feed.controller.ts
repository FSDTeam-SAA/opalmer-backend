import AppError from '../errors/AppError';
import catchAsync from '../utils/catchAsync';
import { assertClass, assertSchool, assertUser, deny, isAdministrator, objectId, sameId, visibleClassIds } from '../services/access.service';
import { StuAssignToClass } from '../models/stuAssignToClass.model';
import { Announcement } from '../models/announcement.model';
import { TeacherResource } from '../models/teacherResource.model';
import { Homework } from '../models/homework.model';
import { deliverFiles } from '../utils/cloudinary';
import { Class } from '../models/class.model';
import { User } from '../models/user.model';
import { notifyClass } from '../sockets/notification.service';
import { readerLanguage } from '../constants/languages';
import { isSupportedLanguage, translateDetailed } from '../services/translation.service';
import { assertHelpAssignment } from './teacherTools.controller';
import {
  MAX_ATTACHMENTS,
  mergeAttachments,
  optionalText,
  parseDateField,
  parseIdList,
  parseLinks,
  requiredTitle,
  uploadAttachments,
  uploadedFiles,
} from '../services/resourceContent.service';

/**
 * Who may read a student's feed:
 * - student: only themself (studentId optional; any other value → 403)
 * - parent: studentId required and must be a linked child (otherwise 403)
 * - teacher / administrator / admin: studentId required, normal staff access rules
 */
export const resolveFeedStudent = async (actor: any, raw: unknown): Promise<string> =>
  (await resolveFeedTarget(actor, raw)).id;

// The student plus their school (for school-wide Homework Help posts).
const resolveFeedTarget = async (actor: any, raw: unknown): Promise<{ id: string; schoolId?: string }> => {
  const requested = raw === undefined || raw === null || raw === '' ? undefined : raw;
  if (actor.type === 'student' && !isAdministrator(actor)) {
    if (requested !== undefined && !sameId(requested, actor)) deny('You can only view your own feed');
    return { id: String(actor._id), schoolId: actor.schoolId ? String(actor.schoolId) : undefined };
  }
  if (requested === undefined) throw new AppError(400, 'studentId is required');
  if (typeof requested !== 'string') deny();
  // assertUser checks the parent-child link before any lookup, so unknown and
  // unlinked IDs look the same to a parent.
  const target = await assertUser(actor, requested);
  if (target.type !== 'student') deny();
  return { id: String(target._id), schoolId: target.schoolId ? String(target.schoolId) : undefined };
};

const isStaff = (actor: any) => actor.type === 'teacher' || isAdministrator(actor);

// Classes the student is enrolled in; staff only see the ones they can see.
const feedClassIds = async (actor: any, studentId: string) => {
  const enrolled = await StuAssignToClass.find({ studentId }).distinct('classId');
  if (!isStaff(actor) || actor.role === 'admin') return enrolled;
  const visible = (await visibleClassIds(actor)).map(String);
  return enrolled.filter((id: any) => visible.includes(String(id)));
};

const classRef = (cls: any) => {
  if (!cls || typeof cls !== 'object' || !cls._id) return cls ?? null;
  const name = [cls.subject, cls.grade !== undefined && cls.grade !== null ? `Grade ${cls.grade}` : '', cls.section].filter(Boolean).join(' · ');
  return { _id: cls._id, name, className: name, subject: cls.subject, grade: cls.grade, section: cls.section };
};

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|ogv|avi|mkv)$/i;
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|heic|heif|bmp|svg)$/i;
const VIDEO_HOST = /(^|\.)(youtube\.com|youtu\.be|vimeo\.com|player\.vimeo\.com)$/i;

const pathOf = (value?: string) => {
  if (!value) return '';
  try { return new URL(value).pathname; } catch { return value; }
};
const hostOf = (value?: string) => {
  try { return value ? new URL(value).hostname : ''; } catch { return ''; }
};

/** pdf | video | image | link | file, from the file name/extension, Cloudinary resource type or link host. */
export const resourceType = (resource: { file?: { url?: string; filename?: string; mimetype?: string } | null; link?: string | null }): 'pdf' | 'video' | 'image' | 'link' | 'file' => {
  const file = resource.file;
  if (file?.url) {
    const name = `${file.filename ?? ''} ${pathOf(file.url)}`;
    const mime = String(file.mimetype ?? '');
    if (mime === 'application/pdf' || /\.pdf(\s|$)/i.test(name)) return 'pdf';
    if (mime.startsWith('video/') || VIDEO_EXT.test(file.filename ?? '') || VIDEO_EXT.test(pathOf(file.url))) return 'video';
    if (mime.startsWith('image/') || IMAGE_EXT.test(file.filename ?? '') || IMAGE_EXT.test(pathOf(file.url))) return 'image';
    return 'file';
  }
  const link = resource.link ?? '';
  if (!link) return 'file';
  if (VIDEO_HOST.test(hostOf(link)) || VIDEO_EXT.test(pathOf(link))) return 'video';
  if (/\.pdf$/i.test(pathOf(link))) return 'pdf';
  if (IMAGE_EXT.test(pathOf(link))) return 'image';
  return 'link';
};

const resourceUrl = (resource: any): string => {
  if (resource.file?.url) {
    const delivered: any = deliverFiles({ url: resource.file.url });
    return delivered?.downloadUrl ?? resource.file.url;
  }
  return resource.link ?? '';
};

// New posts carry several files/links; legacy rows one `file` or `link`.
const primaryOf = (resource: any) => {
  if (resource.file?.url || resource.link) return resource;
  const file = resource.files?.[0];
  if (file?.url) return { file: { url: file.url, filename: file.filename, mimetype: file.mimeType } };
  const link = resource.links?.[0]?.url;
  return link ? { link } : resource;
};

export const shapeResource = (resource: any) => {
  const primary = primaryOf(resource);
  return {
    _id: resource._id,
    title: resource.title,
    type: resourceType(primary),
    url: resourceUrl(primary),
    filename: primary.file?.filename ?? '',
    createdAt: resource.createdAt,
    // The automatically populated date of the post (legacy rows: creation time).
    date: resource.resourceDate ?? resource.createdAt,
    description: resource.description ?? '',
    section: resource.section ?? (resource.homeworkId ? 'homework_help' : 'resource'),
    links: (resource.links ?? []).map((link: any) => ({ url: link.url, title: link.title ?? '', kind: link.kind ?? 'link' })),
    // Signed downloadUrl is added for raw files (PDF/Word).
    files: deliverFiles((resource.files ?? []).map((file: any) => ({
      url: file.url, public_id: file.public_id, filename: file.filename ?? '', mimeType: file.mimeType ?? '',
    }))),
    classId: classRef(resource.classId),
    schoolWide: !resource.classId,
    ...(resource.homeworkId ? { homeworkId: resource.homeworkId } : {}),
  };
};

const helpOnly = { $or: [{ homeworkId: { $ne: null } }, { section: 'homework_help' }] };

// Resources the student may see: class-wide or targeted at them, and for
// homework help only when the assignment is published and assigned to them.
// School-wide Homework Help posts (administrators) are included for enrolled students.
const visibleResources = async (actor: any, student: { id: string; schoolId?: string }, homeworkOnly: boolean) => {
  const studentId = student.id;
  const classIds = await feedClassIds(actor, studentId);
  if (!classIds.length) return [];
  const scope = student.schoolId
    ? { $or: [{ classId: { $in: classIds } }, { classId: null, schoolId: student.schoolId }] }
    : { classId: { $in: classIds } };
  const resources: any[] = await TeacherResource.find({
    $and: [
      scope,
      { $or: [{ studentId: null }, { studentId }] },
      ...(homeworkOnly ? [helpOnly] : []),
    ],
  }).sort({ resourceDate: -1, createdAt: -1 }).limit(300)
    .populate('classId', 'subject grade section')
    .lean();
  const homeworkIds = [...new Set(resources.filter(r => r.homeworkId).map(r => String(r.homeworkId)))];
  const homework = new Map((homeworkIds.length
    ? await Homework.find({ _id: { $in: homeworkIds } }).select('title status studentIds archived').lean()
    : []).map((hw: any) => [String(hw._id), hw]));
  return resources.filter(resource => {
    if (!resource.homeworkId) return !homeworkOnly || resource.section === 'homework_help';
    const hw: any = homework.get(String(resource.homeworkId));
    if (!hw || hw.status === 'draft' || hw.archived) return false;
    const targets = hw.studentIds ?? [];
    return !targets.length || targets.some((id: any) => sameId(id, studentId));
  }).map(resource => resource.homeworkId ? { ...resource, homework: homework.get(String(resource.homeworkId)) } : resource);
};

export const feedAnnouncements = catchAsync(async (req, res) => {
  const actor = req.user as any;
  const studentId = await resolveFeedStudent(actor, req.query.studentId);
  const classIds = await feedClassIds(actor, studentId);
  // Respect the teacher's audience choice for students and parents.
  const audience = actor.type === 'parent' ? { notifyParent: { $ne: false } } : actor.type === 'student' ? { notifyStudent: { $ne: false } } : {};
  const rows: any[] = classIds.length ? await Announcement.find({ classId: { $in: classIds }, ...audience })
    .sort({ createdAt: -1 }).limit(200)
    .populate('classId', 'subject grade section')
    .populate('teacherId', 'username avatar')
    .lean() : [];
  res.json({
    success: true,
    data: rows.map(row => ({
      _id: row._id, title: row.title, message: row.message, createdAt: row.createdAt,
      // Signed downloadUrl is added for raw files (PDF/Office documents).
      attachments: deliverFiles((row.attachments ?? []).map((file: any) => ({
        url: file.url, public_id: file.public_id, filename: file.filename ?? '', kind: file.kind,
        mimeType: file.mimeType ?? '', size: file.size ?? 0, ...(file.durationSec != null ? { durationSec: file.durationSec } : {}),
      }))),
      classId: classRef(row.classId),
      teacherId: row.teacherId ? { _id: row.teacherId._id, username: row.teacherId.username, avatar: row.teacherId.avatar } : null,
    })),
  });
});

/**
 * POST /feed/announcements/translate { announcementIds (<= 10), studentId?, lang? }
 * Same access rules as reading the announcements; ids the reader cannot see are skipped.
 */
export const translateAnnouncements = catchAsync(async (req, res) => {
  const actor = req.user as any;
  const { announcementIds, studentId: requested } = req.body ?? {};
  if (!Array.isArray(announcementIds) || !announcementIds.length || announcementIds.length > 10) throw new AppError(400, 'Choose 1 to 10 announcements');
  const ids = [...new Set(announcementIds.map((id: unknown) => objectId(id, 'announcement ID')))];
  const lang = req.body.lang ?? readerLanguage(actor.language);
  if (!isSupportedLanguage(lang)) throw new AppError(400, 'Unsupported language');
  const studentId = await resolveFeedStudent(actor, requested);
  const classIds = await feedClassIds(actor, studentId);
  const audience = actor.type === 'parent' ? { notifyParent: { $ne: false } } : actor.type === 'student' ? { notifyStudent: { $ne: false } } : {};
  const rows: any[] = classIds.length
    ? await Announcement.find({ _id: { $in: ids }, classId: { $in: classIds }, ...audience }).select('title message +translations').lean()
    : [];
  const items: any[] = [];
  for (const row of rows) {
    const cached = row.translations instanceof Map ? row.translations.get(lang) : row.translations?.[lang];
    if (cached) { items.push({ announcementId: String(row._id), title: cached.title, message: cached.message, sourceLang: cached.sourceLang ?? '' }); continue; }
    const [title, message] = await translateDetailed([row.title, row.message], lang);
    const value = { title: title.text, message: message.text, sourceLang: message.sourceLang };
    try { await Announcement.updateOne({ _id: row._id }, { $set: { [`translations.${lang}`]: value } }); } catch { /* caching is best effort */ }
    items.push({ announcementId: String(row._id), ...value });
  }
  res.json({ success: true, data: { lang, items } });
});

export const feedResources = catchAsync(async (req, res) => {
  const student = await resolveFeedTarget(req.user, req.query.studentId);
  const rows = await visibleResources(req.user, student, false);
  res.json({ success: true, data: rows.map(shapeResource) });
});

export const feedHomeworkHelp = catchAsync(async (req, res) => {
  const student = await resolveFeedTarget(req.user, req.query.studentId);
  const rows = await visibleResources(req.user, student, true);
  res.json({
    success: true,
    data: rows.map(row => ({
      ...shapeResource(row),
      homework: row.homework ? { _id: row.homework._id, title: row.homework.title } : null,
    })),
  });
});


/* ------------------------------------------------------------------------ *
 * Homework Help posts: teachers post for their classes; administrators for  *
 * any class in their school or the whole school; admins anywhere. Parents   *
 * and students only read (GET /feed/homework-help above).                   *
 * ------------------------------------------------------------------------ */

const canPostHelp = (actor: any) => actor?.type === 'teacher' || isAdministrator(actor);
const notifyEnabled = (value: unknown) => value !== false && value !== 'false';

// Author, a school administrator for that school/class, or the platform admin.
const assertCanEditHelp = async (actor: any, resource: any) => {
  if (actor.role === 'admin') return;
  if (actor.role === 'administrator') {
    if (resource.classId) await assertClass(actor, resource.classId, true);
    else assertSchool(actor, resource.schoolId);
    return;
  }
  if (!sameId(resource.teacherId, actor)) deny('You can only change Homework Help you added');
};

const canEditHelp = (actor: any, resource: any, schoolClassIds: string[]) => {
  if (actor.role === 'admin') return true;
  if (actor.role === 'administrator') {
    return resource.classId ? schoolClassIds.includes(String(resource.classId?._id ?? resource.classId)) : sameId(resource.schoolId, actor.schoolId);
  }
  return sameId(resource.teacherId, actor);
};

/** GET /feed/homework-help/manage?classId= : the staff view of Homework Help. */
export const listHomeworkHelpPosts = catchAsync(async (req, res) => {
  const actor = req.user as any;
  if (!canPostHelp(actor)) deny('Only teachers and school staff can manage Homework Help');
  const schoolId = actor.role === 'admin' ? (req.query.schoolId ? objectId(req.query.schoolId, 'school ID') : undefined) : actor.schoolId;
  let classIds: any[];
  if (req.query.classId) {
    const cls = await assertClass(actor, objectId(req.query.classId, 'class ID'));
    classIds = [cls._id];
  } else if (actor.role === 'admin' && schoolId) {
    // The platform admin looks at one school at a time.
    const teachers = await User.find({ schoolId, type: 'teacher' }).distinct('_id');
    classIds = await Class.find({ teacherId: { $in: teachers } }).distinct('_id');
  } else {
    classIds = await visibleClassIds(actor);
  }
  const scope: any[] = [{ classId: { $in: classIds } }];
  if (schoolId) scope.push({ classId: null, schoolId });
  else if (actor.role === 'admin' && !req.query.classId) scope.push({ classId: null });
  const rows: any[] = await TeacherResource.find({ $and: [{ $or: scope }, helpOnly] })
    .sort({ resourceDate: -1, createdAt: -1 }).limit(300)
    .populate('classId', 'subject grade section')
    .populate('homeworkId', 'title')
    .lean();
  const schoolClassIds = classIds.map(String);
  res.json({
    success: true,
    data: rows.map(row => ({
      ...shapeResource({ ...row, homeworkId: row.homeworkId?._id ?? row.homeworkId }),
      homework: row.homeworkId && typeof row.homeworkId === 'object' ? { _id: row.homeworkId._id, title: row.homeworkId.title } : null,
      canEdit: canEditHelp(actor, row, schoolClassIds),
    })),
  });
});

/** POST /feed/homework-help (multipart `files`, JSON `links`). */
export const createHomeworkHelpPost = catchAsync(async (req, res) => {
  const actor = req.user as any;
  if (!canPostHelp(actor)) deny('Parents and students can view Homework Help but cannot add it');
  const title = requiredTitle(req.body.title);
  const description = optionalText(req.body.description, 'Text', 20000) ?? '';
  const links = parseLinks(req.body.links) ?? [];
  const resourceDate = parseDateField(req.body.resourceDate ?? req.body.date, 'date') ?? new Date();
  const files = uploadedFiles(req, 'files');
  if (files.length > MAX_ATTACHMENTS) throw new AppError(400, `Attach at most ${MAX_ATTACHMENTS} files`);
  if (!description && !links.length && !files.length) {
    throw new AppError(400, 'Add written instructions, a link/video or a file');
  }

  let classId: string | undefined;
  let schoolId: string | undefined;
  if (req.body.classId) {
    classId = objectId(req.body.classId, 'class ID');
    const cls = await assertClass(actor, classId, true);
    if (actor.type === 'teacher' && !isAdministrator(actor) && !sameId(cls.teacherId, actor)) {
      deny('Only the class teacher can add Homework Help to this class');
    }
  } else if (!isAdministrator(actor)) {
    throw new AppError(400, 'Choose a class');
  } else {
    schoolId = actor.role === 'admin' ? objectId(req.body.schoolId, 'school ID') : String(actor.schoolId ?? '');
    if (!schoolId) throw new AppError(400, 'Choose a class or school');
    assertSchool(actor, schoolId);
  }

  let homework: any;
  if (req.body.homeworkId) {
    if (!classId) throw new AppError(400, 'Choose the class of this assignment');
    homework = await assertHelpAssignment(actor, req.body.homeworkId, true);
    if (!sameId(homework.classId, classId)) throw new AppError(400, 'Assignment belongs to another class');
    if (homework.status === 'draft') throw new AppError(400, 'Publish the assignment before adding homework help');
  }

  const saved = await uploadAttachments(files);
  const resource: any = await TeacherResource.create({
    teacherId: actor._id, classId, schoolId, homeworkId: homework?._id, section: 'homework_help',
    title, description, resourceDate, links, files: saved,
  });

  let notificationWarning: string | undefined;
  if (classId) {
    try {
      await notifyClass({
        classId, type: 'homework_help', id: homework?._id ?? resource._id,
        message: homework ? `Homework help for ${homework.title}: ${title}` : `Homework help: ${title}`,
        eventKey: `help:${resource._id}`,
        notifyStudent: notifyEnabled(req.body.notifyStudent), notifyParent: notifyEnabled(req.body.notifyParent),
      });
    } catch { notificationWarning = 'Homework Help saved, but some notifications could not be sent.'; }
  }
  const plain = typeof resource.toObject === 'function' ? resource.toObject() : resource;
  res.status(201).json({ success: true, data: { ...shapeResource(plain), canEdit: true }, notificationWarning });
});

/** PATCH /feed/homework-help/:id : title, description, date, links, add `files`, `removeFiles`. */
export const updateHomeworkHelpPost = catchAsync(async (req, res) => {
  const actor = req.user as any;
  if (!canPostHelp(actor)) deny();
  const resource: any = await TeacherResource.findById(objectId(String(req.params.id)));
  if (!resource) throw new AppError(404, 'Homework Help not found');
  await assertCanEditHelp(actor, resource);
  const updates: Record<string, unknown> = {};
  if (req.body.title !== undefined) updates.title = requiredTitle(req.body.title);
  const description = optionalText(req.body.description, 'Text', 20000);
  if (description !== undefined) updates.description = description;
  const links = parseLinks(req.body.links);
  if (links !== undefined) updates.links = links;
  const date = parseDateField(req.body.resourceDate ?? req.body.date, 'date');
  if (date) updates.resourceDate = date;
  const remove = parseIdList(req.body.removeFiles);
  const files = uploadedFiles(req, 'files');
  if (remove.length || files.length) {
    mergeAttachments(resource.files, remove, files.map(() => ({ url: '', public_id: '', filename: '', mimeType: '' })));
    updates.files = mergeAttachments(resource.files, remove, await uploadAttachments(files));
  }
  const updated: any = await TeacherResource.findByIdAndUpdate(resource._id, updates, { new: true, runValidators: true }).lean();
  res.json({ success: true, data: { ...shapeResource(updated), canEdit: true } });
});

/** DELETE /feed/homework-help/:id (files are cleaned up by the media cleanup plugin). */
export const deleteHomeworkHelpPost = catchAsync(async (req, res) => {
  const actor = req.user as any;
  if (!canPostHelp(actor)) deny();
  const resource: any = await TeacherResource.findById(objectId(String(req.params.id)));
  if (!resource) throw new AppError(404, 'Homework Help not found');
  await assertCanEditHelp(actor, resource);
  await TeacherResource.findByIdAndDelete(resource._id);
  res.json({ success: true, message: 'Homework Help deleted' });
});

