import AppError from '../errors/AppError';
import catchAsync from '../utils/catchAsync';
import { assertUser, deny, isAdministrator, sameId, visibleClassIds } from '../services/access.service';
import { StuAssignToClass } from '../models/stuAssignToClass.model';
import { Announcement } from '../models/announcement.model';
import { TeacherResource } from '../models/teacherResource.model';
import { Homework } from '../models/homework.model';
import { deliverFiles } from '../utils/cloudinary';

/**
 * Who may read a student's feed:
 * - student: only themself (studentId optional; any other value → 403)
 * - parent: studentId required and must be a linked child (otherwise 403)
 * - teacher / administrator / admin: studentId required, normal staff access rules
 */
export const resolveFeedStudent = async (actor: any, raw: unknown): Promise<string> => {
  const requested = raw === undefined || raw === null || raw === '' ? undefined : raw;
  if (actor.type === 'student' && !isAdministrator(actor)) {
    if (requested !== undefined && !sameId(requested, actor)) deny('You can only view your own feed');
    return String(actor._id);
  }
  if (requested === undefined) throw new AppError(400, 'studentId is required');
  if (typeof requested !== 'string') deny();
  // assertUser checks the parent-child link before any lookup, so unknown and
  // unlinked IDs look the same to a parent.
  const target = await assertUser(actor, requested);
  if (target.type !== 'student') deny();
  return String(target._id);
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

const shapeResource = (resource: any) => ({
  _id: resource._id,
  title: resource.title,
  type: resourceType(resource),
  url: resourceUrl(resource),
  filename: resource.file?.filename ?? '',
  createdAt: resource.createdAt,
  classId: classRef(resource.classId),
  ...(resource.homeworkId ? { homeworkId: resource.homeworkId } : {}),
});

// Resources the student may see: class-wide or targeted at them, and for
// homework help only when the assignment is published and assigned to them.
const visibleResources = async (actor: any, studentId: string, homeworkOnly: boolean) => {
  const classIds = await feedClassIds(actor, studentId);
  if (!classIds.length) return [];
  const resources: any[] = await TeacherResource.find({
    classId: { $in: classIds },
    $or: [{ studentId: null }, { studentId }],
    ...(homeworkOnly ? { homeworkId: { $ne: null } } : {}),
  }).sort({ createdAt: -1 }).limit(300)
    .populate('classId', 'subject grade section')
    .lean();
  const homeworkIds = [...new Set(resources.filter(r => r.homeworkId).map(r => String(r.homeworkId)))];
  const homework = new Map((homeworkIds.length
    ? await Homework.find({ _id: { $in: homeworkIds } }).select('title status studentIds archived').lean()
    : []).map((hw: any) => [String(hw._id), hw]));
  return resources.filter(resource => {
    if (!resource.homeworkId) return !homeworkOnly;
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
      classId: classRef(row.classId),
      teacherId: row.teacherId ? { _id: row.teacherId._id, username: row.teacherId.username, avatar: row.teacherId.avatar } : null,
    })),
  });
});

export const feedResources = catchAsync(async (req, res) => {
  const studentId = await resolveFeedStudent(req.user, req.query.studentId);
  const rows = await visibleResources(req.user, studentId, false);
  res.json({ success: true, data: rows.map(shapeResource) });
});

export const feedHomeworkHelp = catchAsync(async (req, res) => {
  const studentId = await resolveFeedStudent(req.user, req.query.studentId);
  const rows = await visibleResources(req.user, studentId, true);
  res.json({
    success: true,
    data: rows.map(row => ({ ...shapeResource(row), homework: { _id: row.homework._id, title: row.homework.title } })),
  });
});

