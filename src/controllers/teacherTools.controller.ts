import AppError from '../errors/AppError';
import catchAsync from '../utils/catchAsync';
import { assertClass, objectId, sameId, visibleStudentIds } from '../services/access.service';
import { Homework } from '../models/homework.model';
import { StuAssignToClass } from '../models/stuAssignToClass.model';
import { TeacherResource } from '../models/teacherResource.model';
import { Announcement } from '../models/announcement.model';
import { notifyClass, notifyStudentFamily } from '../sockets/notification.service';
import { deliverFiles, uploadToCloudinary } from '../utils/cloudinary';
import { discardTempFiles, parseJsonField, uploadedFiles } from '../services/resourceContent.service';
import { ANNOUNCEMENT_FILE_FIELDS, ANNOUNCEMENT_FORMAT_MESSAGE, ANNOUNCEMENT_MAX_FILES, announcementFileAllowed, announcementFileKind, announcementFileLimit } from '../middlewares/attachmentUpload.middleware';
import { Class } from '../models/class.model';
import { Quiz } from '../models/quiz.model';
import { QuizResult } from '../models/quizResult.model';
import { Submission } from '../models/submission.model';
import { User } from '../models/user.model';
import { Room } from '../models/room.model';
import { Message } from '../models/message.model';

export const requiredText = (value: unknown, name: string, max: number): string => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new AppError(400, `Enter ${name} (up to ${max} characters)`);
  }
  return value.trim();
};
export const safeResourceLink = (value: unknown): string | undefined => {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || value.length > 2000) throw new AppError(400, 'Enter a valid HTTPS resource link');
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error();
    return url.href;
  } catch { throw new AppError(400, 'Enter a valid HTTPS resource link'); }
};
const enabled = (value: unknown) => value !== false && value !== 'false';

// A resource cannot widen the audience of its assignment.
export const assertHelpAssignment = async (actor: any, homeworkId: string, write = false) => {
  const homework = await Homework.findById(objectId(homeworkId, 'assignment ID'));
  if (!homework) throw new AppError(404, 'Assignment not found');
  await assertClass(actor, homework.classId, write);
  if (['student', 'parent'].includes(actor.type)) {
    if (homework.status === 'draft') throw new AppError(404, 'Assignment is not published');
    const students = await visibleStudentIds(actor);
    const targets = homework.studentIds ?? [];
    if (targets.length && !students.some(id => targets.some(target => sameId(target, id)))) {
      throw new AppError(403, 'Assignment is not assigned to you');
    }
  }
  return homework;
};

export const listHomeworkHelp = catchAsync(async (req, res) => {
  const homework = await assertHelpAssignment(req.user, String(req.params.homeworkId));
  const query: any = { homeworkId: homework._id };
  if (['student', 'parent'].includes(req.user!.type)) {
    let students = await visibleStudentIds(req.user);
    // Parents can select a child, but cannot request another family's child.
    if (req.query.studentId) {
      const childId = objectId(req.query.studentId, 'student ID');
      if (!students.some(id => sameId(id, childId))) throw new AppError(403, 'Student access denied');
      students = students.filter(id => sameId(id, childId));
    }
    const targets = homework.studentIds ?? [];
    if (targets.length) students = students.filter(id => targets.some(target => sameId(target, id)));
    const enrolled = await StuAssignToClass.find({ classId: homework.classId, studentId: { $in: students } }).distinct('studentId');
    if (!enrolled.length) throw new AppError(403, 'This assignment is not available for the selected student');
    query.$or = [{ studentId: null }, { studentId: { $in: enrolled } }];
  }
  res.json({ success: true, data: await TeacherResource.find(query).sort({ createdAt: -1 }).lean() });
});

export const listResources = catchAsync(async (req, res) => {
  const classId = objectId(req.query.classId, 'class ID');
  await assertClass(req.user, classId, true);
  res.json({ success: true, data: await TeacherResource.find({ classId, teacherId: req.user!._id }).sort({ createdAt: -1 }).lean() });
});

export const createResource = catchAsync(async (req, res) => {
  const classId = objectId(req.body.classId, 'class ID');
  const cls = await assertClass(req.user, classId, true);
  if (!sameId(cls.teacherId, req.user)) throw new AppError(403, 'Only the class teacher can add resources');
  const title = requiredText(req.body.title, 'a resource title', 200);
  const link = safeResourceLink(req.body.link);
  if (!req.file && !link) throw new AppError(400, 'Choose a file or enter a resource link');
  let homework;
  if (req.body.homeworkId) {
    homework = await assertHelpAssignment(req.user, req.body.homeworkId, true);
    if (!sameId(homework.classId, classId)) throw new AppError(400, 'Assignment belongs to another class');
    if (homework.status === 'draft') throw new AppError(400, 'Publish the assignment before adding homework help');
  }
  const studentId = req.body.studentId ? objectId(req.body.studentId, 'student ID') : undefined;
  if (studentId) {
    if (!homework) throw new AppError(400, 'Select an assignment for student-specific help');
    if (!await StuAssignToClass.exists({ classId, studentId })) throw new AppError(403, 'Student is not enrolled in this class');
    if (homework.studentIds?.length && !homework.studentIds.some(id => sameId(id, studentId))) throw new AppError(400, 'Assignment is not assigned to this student');
  }
  let file;
  if (req.file) {
    const uploaded = await uploadToCloudinary(req.file.path);
    if (!uploaded) throw new AppError(502, 'Resource upload failed. Please retry.');
    file = { url: uploaded.secure_url, public_id: uploaded.public_id, filename: req.file.originalname };
  }
  const resource = await TeacherResource.create({ classId, teacherId: req.user!._id, title, link, file, homeworkId: homework?._id, studentId });
  // Saving is distinct from delivery: never ask users to re-upload a saved file.
  let notificationWarning: string | undefined;
  if (homework) {
    const event = { classId, type: 'homework_help', id: homework._id, message: `Homework help for ${homework.title}: ${title}`, eventKey: `help:${resource._id}`, notifyStudent: enabled(req.body.notifyStudent), notifyParent: enabled(req.body.notifyParent) };
    try {
      const targets = studentId ? [studentId] : homework.studentIds;
      if (targets?.length) await Promise.all(targets.map(id => notifyStudentFamily({ ...event, studentId: id })));
      else await notifyClass(event);
    } catch { notificationWarning = 'Resource saved, but some notifications could not be sent.'; }
  } else {
    try {
      await notifyClass({ classId, type: 'resource', id: resource._id, message: `New resource: ${title}`, eventKey: `resource:${resource._id}`, notifyStudent: enabled(req.body.notifyStudent), notifyParent: enabled(req.body.notifyParent) });
    } catch { notificationWarning = 'Resource saved, but some notifications could not be sent.'; }
  }
  res.status(201).json({ success: true, data: resource, notificationWarning });
});

export const listAnnouncements = catchAsync(async (req, res) => {
  const classId = objectId(req.query.classId, 'class ID');
  await assertClass(req.user, classId, true);
  res.json({ success: true, data: deliverFiles(await Announcement.find({ classId, teacherId: req.user!._id }).sort({ createdAt: -1 }).lean()) });
});

const plain = (record: any) => (typeof record?.toObject === 'function' ? record.toObject() : record);

/** Optional `attachmentMeta`: JSON `[{ filename, durationSec }]` for voice notes and audio files. */
export const parseAttachmentMeta = (raw: unknown): Map<string, number> => {
  const durations = new Map<string, number>();
  let value: unknown;
  try { value = parseJsonField(raw); } catch { return durations; }
  if (!Array.isArray(value)) return durations;
  for (const item of value as any[]) {
    const seconds = Number(item?.durationSec);
    if (typeof item?.filename === 'string' && Number.isFinite(seconds) && seconds >= 0 && seconds <= 3600) {
      durations.set(item.filename, Math.round(seconds));
    }
  }
  return durations;
};

/** Validates count, type and per-kind size before anything reaches Cloudinary. */
export const checkAnnouncementFiles = (files: Express.Multer.File[]) => {
  if (files.length > ANNOUNCEMENT_MAX_FILES) throw new AppError(400, `Attach at most ${ANNOUNCEMENT_MAX_FILES} files`);
  for (const file of files) {
    const kind = announcementFileKind(file);
    if (!kind || !announcementFileAllowed(file)) throw new AppError(400, ANNOUNCEMENT_FORMAT_MESSAGE);
    if ((file.size ?? 0) > announcementFileLimit(kind)) {
      throw new AppError(413, `${file.originalname} is too large. ${kind === 'audio' ? 'Audio files can be up to 25 MB' : 'Images and documents can be up to 20 MB'}.`);
    }
  }
};

export const uploadAnnouncementFiles = async (files: Express.Multer.File[], durations: Map<string, number>) => {
  const saved: any[] = [];
  try {
    for (const file of files) {
      const kind = announcementFileKind(file)!;
      const uploaded = await uploadToCloudinary(file.path);
      if (!uploaded) throw new AppError(502, `Could not upload ${file.originalname}. Please retry.`);
      const duration = kind === 'audio'
        ? durations.get(file.originalname) ?? (Number.isFinite(Number((uploaded as any).duration)) ? Math.round(Number((uploaded as any).duration)) : undefined)
        : undefined;
      saved.push({
        url: uploaded.secure_url, public_id: uploaded.public_id, filename: file.originalname, kind,
        mimeType: file.mimetype, size: file.size ?? 0, ...(duration !== undefined ? { durationSec: duration } : {}),
      });
    }
    return saved;
  } catch (error) {
    discardTempFiles(files);
    throw error;
  }
};

export const createAnnouncement = catchAsync(async (req, res) => {
  // JSON bodies keep working; multipart adds `files` (or `files[]`) in the same request.
  const files = uploadedFiles(req, ...ANNOUNCEMENT_FILE_FIELDS);
  let announcement: any;
  try {
    const classId = objectId(req.body.classId, 'class ID');
    const cls = await assertClass(req.user, classId, true);
    if (!sameId(cls.teacherId, req.user)) throw new AppError(403, 'Only the class teacher can send announcements');
    const title = requiredText(req.body.title, 'a title', 200);
    const message = requiredText(req.body.message, 'a message', 10000);
    const notifyStudent = enabled(req.body.notifyStudent), notifyParent = enabled(req.body.notifyParent);
    if (!notifyStudent && !notifyParent) throw new AppError(400, 'Select students, parents or both');
    checkAnnouncementFiles(files);
    // Files are saved before the announcement, so notifications never point at missing files.
    const attachments = await uploadAnnouncementFiles(files, parseAttachmentMeta(req.body.attachmentMeta));
    announcement = await Announcement.create({ teacherId: req.user!._id, classId, title, message, notifyStudent, notifyParent, attachments });
  } catch (error) {
    discardTempFiles(files);
    throw error;
  }
  const sent = await deliverAnnouncement(announcement);
  res.status(201).json({ success: true, data: deliverFiles(plain(announcement)), notificationWarning: sent ? undefined : 'Announcement saved. Some notifications failed; retry from announcement history.' });
});

async function deliverAnnouncement(announcement: any) {
  try {
    await notifyClass({ classId: announcement.classId, type: 'announcement', id: announcement._id, message: `${announcement.title}${announcement.attachments?.length ? ' (with attachments)' : ''}: ${announcement.message}`, eventKey: `announcement:${announcement._id}`, notifyStudent: announcement.notifyStudent, notifyParent: announcement.notifyParent });
    announcement.deliveryStatus = 'sent';
  } catch { announcement.deliveryStatus = 'failed'; }
  await announcement.save();
  return announcement.deliveryStatus === 'sent';
}

export const retryAnnouncement = catchAsync(async (req, res) => {
  const announcement = await Announcement.findOne({ _id: objectId(String(req.params.id)), teacherId: req.user!._id });
  if (!announcement) throw new AppError(404, 'Announcement not found');
  await assertClass(req.user, announcement.classId, true);
  const sent = await deliverAnnouncement(announcement);
  res.json({ success: true, data: deliverFiles(plain(announcement)), notificationWarning: sent ? undefined : 'Some notifications still could not be sent. Please retry later.' });
});

export const teacherActivity = catchAsync(async (req, res) => {
  const classIds = await Class.find({ teacherId: req.user!._id }).distinct('_id');
  const quizzes = await Quiz.find({ classId: { $in: classIds } }).distinct('_id');
  const [submissions, reviews, autoGraded] = await Promise.all([
    Submission.find({ classId: { $in: classIds }, status: { $ne: 'draft' } }).sort({ submittedAt: -1 }).limit(5).populate('studentId', 'username Id').populate('homeworkId', 'title classId').lean(),
    QuizResult.find({ quizId: { $in: quizzes }, 'progress.status': 'completed', gradeStatus: 'pending_review' }).sort({ submittedAt: -1 }).limit(5).populate('studentId', 'username Id').populate('quizId', 'title classId').lean(),
    QuizResult.find({ quizId: { $in: quizzes }, 'progress.status': 'completed' }).sort({ submittedAt: -1 }).limit(5).populate('studentId', 'username Id').populate('quizId', 'title classId').lean(),
  ]);
  res.json({ success: true, data: { submissions, reviews, autoGraded } });
});

const studentRef = (student: any) => student && typeof student === 'object' && student._id
  ? { _id: student._id, username: student.username, Id: student.Id, avatar: student.avatar } : null;
const className = (cls: any) => [cls.subject, cls.grade !== undefined && cls.grade !== null ? `Grade ${cls.grade}` : '', cls.section].filter(Boolean).join(' · ');

/** GET /teacher-tools/home — one call for the teacher home screen. */
export const teacherHome = catchAsync(async (req, res) => {
  const teacherId = req.user!._id;
  const [me, classes] = await Promise.all([
    User.findById(teacherId).select('username subjects avatar Id').lean(),
    Class.find({ teacherId }).select('subject grade section period').sort({ period: 1, subject: 1 }).lean(),
  ]);
  const classIds = classes.map((cls: any) => cls._id);
  const quizzes: any[] = classIds.length ? await Quiz.find({ classId: { $in: classIds } }).select('_id title classId').lean() : [];
  const quizIds = quizzes.map(quiz => quiz._id);
  const rooms = await Room.find({ 'participants.userId': teacherId }).distinct('_id');
  const unreadFilter = { roomId: { $in: rooms }, userId: { $ne: teacherId }, readBy: { $ne: teacherId }, isDeleted: { $ne: true } };
  const completed = { quizId: { $in: quizIds }, 'progress.status': 'completed' };
  const studentFields = 'username Id avatar';

  const [pendingReview, ungradedSubmissions, unreadMessages, submissions, quizSubmissions, pendingResults, otherResults, messages] = await Promise.all([
    quizIds.length ? QuizResult.countDocuments({ ...completed, gradeStatus: 'pending_review' }) : 0,
    classIds.length ? Submission.countDocuments({ classId: { $in: classIds }, status: 'submitted' }) : 0,
    rooms.length ? Message.countDocuments(unreadFilter) : 0,
    classIds.length ? Submission.find({ classId: { $in: classIds }, status: { $ne: 'draft' } }).sort({ submittedAt: -1 }).limit(10)
      .populate('studentId', studentFields).populate('homeworkId', 'title').lean() : [],
    quizIds.length ? QuizResult.find(completed).sort({ submittedAt: -1, updatedAt: -1 }).limit(10).populate('studentId', studentFields).lean() : [],
    quizIds.length ? QuizResult.find({ ...completed, gradeStatus: 'pending_review' }).sort({ submittedAt: -1, updatedAt: -1 }).limit(10).populate('studentId', studentFields).lean() : [],
    quizIds.length ? QuizResult.find({ ...completed, gradeStatus: { $ne: 'pending_review' } }).sort({ submittedAt: -1, updatedAt: -1 }).limit(10).populate('studentId', studentFields).lean() : [],
    rooms.length ? Message.find({ roomId: { $in: rooms }, userId: { $ne: teacherId }, isDeleted: { $ne: true } }).sort({ created_at: -1 }).limit(5)
      .populate('userId', 'username Id avatar type').lean() : [],
  ]);
  const quizById = new Map(quizzes.map(quiz => [String(quiz._id), quiz]));

  const recentSubmissions = [
    ...(submissions as any[]).map(row => ({
      kind: 'homework' as const, id: row._id, homeworkId: row.homeworkId?._id ?? row.homeworkId, title: row.homeworkId?.title ?? '',
      student: studentRef(row.studentId), submittedAt: row.submittedAt ?? row.updatedAt, classId: row.classId, status: row.status,
    })),
    ...(quizSubmissions as any[]).map(row => {
      const quiz: any = quizById.get(String(row.quizId));
      return {
        kind: 'quiz' as const, id: row._id, quizId: row.quizId, title: quiz?.title ?? '',
        student: studentRef(row.studentId), submittedAt: row.submittedAt ?? row.updatedAt, classId: quiz?.classId, status: row.gradeStatus,
      };
    }),
  ].sort((a, b) => new Date(b.submittedAt ?? 0).getTime() - new Date(a.submittedAt ?? 0).getTime()).slice(0, 10);

  const autoGraded = [...(pendingResults as any[]), ...(otherResults as any[])].slice(0, 10).map(row => ({
    resultId: row._id, quizId: row.quizId, quizTitle: quizById.get(String(row.quizId))?.title ?? '',
    student: studentRef(row.studentId), score: row.score ?? 0, total: row.progress?.totalQuestions ?? row.answers?.length ?? 0,
    percentage: row.percentage ?? 0, gradeStatus: row.gradeStatus ?? 'pending_review', source: row.source ?? 'online',
    autoGraded: Boolean(row.autoGraded), submittedAt: row.submittedAt ?? row.updatedAt,
  }));

  res.json({
    success: true,
    data: {
      teacher: {
        _id: teacherId, username: (me as any)?.username, Id: (me as any)?.Id, avatar: (me as any)?.avatar,
        subjects: (me as any)?.subjects?.length ? (me as any).subjects : [...new Set(classes.map((cls: any) => cls.subject).filter(Boolean))],
        classes: classes.map((cls: any) => ({ _id: cls._id, name: className(cls), subject: cls.subject, gradeLevel: cls.grade, section: cls.section, period: cls.period ?? null })),
      },
      counts: { pendingReview, ungradedSubmissions, unreadMessages },
      recentSubmissions,
      autoGraded,
      recentMessages: (messages as any[]).map(row => ({
        roomId: row.roomId, conversationId: row.roomId,
        from: row.userId ? { _id: row.userId._id, username: row.userId.username, Id: row.userId.Id, avatar: row.userId.avatar, type: row.userId.type } : null,
        text: row.message || (row.file?.length ? 'Attachment' : ''), createdAt: row.created_at,
      })),
    },
  });
});
