import AppError from '../errors/AppError';
import catchAsync from '../utils/catchAsync';
import { Homework } from '../models/homework.model';
import { Submission } from '../models/submission.model';
import { Class } from '../models/class.model';
import { StuAssignToClass } from '../models/stuAssignToClass.model';
import { assertClass, assertUser, sameId } from '../services/access.service';
import { uploadToCloudinary } from '../utils/cloudinary';
import { createNotification, notifyStudentFamily, emitStudentDataChanged, emitUserDataChanged } from '../sockets/notification.service';

const assignment = async (actor: any, id: string, write = false) => {
  const homework = await Homework.findById(id);
  if (!homework) throw new AppError(404, 'Assignment not found');
  await assertClass(actor, homework.classId, write);
  if (actor.type === 'student' && homework.status === 'draft') throw new AppError(403, 'Assignment is not published');
  if (actor.type === 'student' && homework.studentIds?.length && !homework.studentIds.some(s => sameId(s, actor._id))) throw new AppError(403, 'Assignment is not assigned to you');
  return homework;
};
/** True when work is handed in after the assignment's due date. */
export const isLate = (dueDate: Date | string | null | undefined, at: Date = new Date()) => {
  if (!dueDate) return false;
  const due = new Date(dueDate);
  return !Number.isNaN(due.getTime()) && at.getTime() > due.getTime();
};
const safe = (record: any, actor: any) => {
  if (!record) return null;
  const data = record.toObject();
  if (['student', 'parent'].includes(actor.type) && data.status !== 'released') { delete data.score; delete data.feedback; delete data.history; }
  return data;
};
export const getSubmission = catchAsync(async (req, res) => {
  const homework = await assignment(req.user, req.params.id);
  const studentId = String(req.query.studentId ?? req.user!._id);
  await assertUser(req.user, studentId);
  const record = await Submission.findOne({ homeworkId: homework._id, studentId });
  res.json({ success: true, data: safe(record, req.user) });
});
export const saveSubmission = catchAsync(async (req, res) => {
  if (req.user?.type !== 'student') throw new AppError(403, 'Student access required');
  const homework = await assignment(req.user, req.params.id);
  const existing = await Submission.findOne({ homeworkId: homework._id, studentId: req.user!._id });
  if (existing && existing.status !== 'draft') throw new AppError(409, 'This assignment has already been submitted');
  const response = String(req.body.response ?? '').trim();
  const files: any[] = existing?.files.map(f => f.toObject()) ?? [];
  for (const file of (req.files as Express.Multer.File[] ?? [])) {
    const uploaded = await uploadToCloudinary(file.path);
    if (!uploaded) throw new AppError(502, 'Attachment upload failed. Try again.');
    files.push({ url: uploaded.secure_url, public_id: uploaded.public_id, filename: file.originalname });
  }
  const submit = req.body.submit === true || req.body.submit === 'true';
  if (submit && !response && !files.length) throw new AppError(400, 'Add a response or a file before submitting');
  // Never blocked after the due date (absent students catch up later); flagged instead.
  const submittedAt = new Date();
  const late = isLate(homework.dueDate, submittedAt);
  const filter: any = existing ? { _id: existing._id, status: 'draft', updatedAt: existing.updatedAt } : { homeworkId: homework._id, studentId: req.user!._id };
  const record = await Submission.findOneAndUpdate(filter, { $set: { homeworkId: homework._id, classId: homework.classId, studentId: req.user!._id, response, files, status: submit ? 'submitted' : 'draft', ...(submit ? { submittedAt, late } : {}) } }, { new: true, upsert: !existing, runValidators: true });
  if (!record) throw new AppError(409, 'Submission changed. Reload and retry.');
  if (submit) {
    const cls = await Class.findById(homework.classId);
    if (cls) await createNotification({ to: cls.teacherId, type: 'submission', id: homework._id, classId: homework.classId, studentId: req.user!._id, message: `A student submitted ${homework.title}${late ? ' (late)' : ''}.`, eventKey: `submission:${record._id}` });
    // Parents see the assignment move from open to submitted right away.
    await emitStudentDataChanged({ type: 'submission', id: homework._id, studentId: req.user!._id, classId: homework.classId });
  }
  res.json({ success: true, data: safe(record, req.user) });
});
export const assignmentSubmissions = catchAsync(async (req, res) => {
  const homework = await assignment(req.user, req.params.id, true);
  const records = await Submission.find({ homeworkId: homework._id }).populate('studentId', 'username Id avatar');
  const roster = await StuAssignToClass.find({ classId: homework.classId }).populate('studentId', 'username Id avatar');
  res.json({ success: true, data: { submissions: records, missing: roster.map(r => r.studentId).filter(s => !records.some(r => sameId(r.studentId, s) && r.status !== 'draft')) } });
});
export const reviewSubmission = catchAsync(async (req, res) => {
  const homework = await assignment(req.user, req.params.id, true);
  const record = await Submission.findOne({ _id: req.params.submissionId, homeworkId: homework._id });
  if (!record || record.status === 'draft') throw new AppError(404, 'Submitted assignment not found');
  const score = Number(req.body.score ?? record.score);
  if (!Number.isFinite(score) || score < 0 || score > (homework.pointsPossible ?? 100)) throw new AppError(400, 'Score is outside the available points');
  const release = req.body.release === true;
  const previousScore = record.score;
  const updated = await Submission.findOneAndUpdate({ _id: record._id, updatedAt: record.updatedAt }, { $set: { score, feedback: String(req.body.feedback ?? '').slice(0, 5000), status: release ? 'released' : 'reviewed', reviewedAt: new Date(), ...(release ? { releasedAt: new Date() } : {}) }, $push: { history: { actorId: req.user!._id, score, previousScore, date: new Date(), reason: String(req.body.reason ?? '') } } }, { new: true });
  if (!updated) throw new AppError(409, 'Submission changed. Reload and retry.');
  emitUserDataChanged(req.user!._id, { type: 'submission', id: homework._id, studentId: record.studentId, classId: homework.classId });
  if (release) await notifyStudentFamily({ studentId: record.studentId, classId: homework.classId, type: 'assignment_grade', id: homework._id, message: `A grade for ${homework.title} is available.`, eventKey: `assignment-grade:${record._id}:${updated.updatedAt.toISOString()}`, notifyStudent: req.body.notifyStudent !== false, notifyParent: req.body.notifyParent !== false });
  res.json({ success: true, data: updated });
});

/** Score a teacher typed: required, a number, within the assignment's points. */
export const parseTeacherScore = (value: unknown, pointsPossible: number | null | undefined) => {
  const points = Number(pointsPossible) > 0 ? Number(pointsPossible) : 100;
  const score = typeof value === 'string' ? Number(value.trim()) : Number(value);
  if (value === undefined || value === null || value === '' || !Number.isFinite(score)) throw new AppError(400, 'Enter a score');
  if (score < 0 || score > points) throw new AppError(400, `Score must be between 0 and ${points}`);
  return score;
};

/**
 * Client: "how grades are added and linked to assignments" was unclear, and
 * teachers could only grade work handed in through the app. This grades any
 * student on the class roster from the gradebook, with or without an online
 * submission (paper or in-class work). A grade that is already released stays
 * released when edited, so students never lose sight of it.
 */
export const gradeStudent = catchAsync(async (req, res) => {
  const homework = await assignment(req.user, req.params.id, true);
  const studentId = String(req.params.studentId);
  if (!(await StuAssignToClass.exists({ classId: homework.classId, studentId }))) throw new AppError(404, 'This student is not in the class');
  if (homework.studentIds?.length && !homework.studentIds.some(s => sameId(s, studentId))) throw new AppError(400, 'This assignment is not assigned to this student');
  const score = parseTeacherScore(req.body.score, homework.pointsPossible);
  const existing = await Submission.findOne({ homeworkId: homework._id, studentId });
  const wasReleased = existing?.status === 'released';
  const release = req.body.release === true || wasReleased;
  const now = new Date();
  const filter: any = existing ? { _id: existing._id, updatedAt: existing.updatedAt } : { homeworkId: homework._id, studentId };
  let updated;
  try {
    updated = await Submission.findOneAndUpdate(filter, {
      $set: {
        classId: homework.classId, score, feedback: String(req.body.feedback ?? '').slice(0, 5000),
        status: release ? 'released' : 'reviewed', reviewedAt: now,
        ...(release && !wasReleased ? { releasedAt: now } : {}),
      },
      $setOnInsert: { source: 'teacher' },
      $push: { history: { actorId: req.user!._id, score, previousScore: existing?.score, date: now, reason: String(req.body.reason ?? '') } },
    }, { new: true, upsert: !existing, runValidators: true });
  } catch (error: any) {
    if (error?.code === 11000) throw new AppError(409, 'This grade changed. Reload and retry.');
    throw error;
  }
  if (!updated) throw new AppError(409, 'This grade changed. Reload and retry.');
  emitUserDataChanged(req.user!._id, { type: 'submission', id: homework._id, studentId, classId: homework.classId });
  if (release && (!wasReleased || existing?.score !== score)) {
    await notifyStudentFamily({ studentId, classId: homework.classId, type: 'assignment_grade', id: homework._id, message: `A grade for ${homework.title} is available.`, eventKey: `assignment-grade:${updated._id}:${updated.updatedAt.toISOString()}`, notifyStudent: req.body.notifyStudent !== false, notifyParent: req.body.notifyParent !== false });
  } else {
    await emitStudentDataChanged({ type: 'submission', id: homework._id, studentId, classId: homework.classId });
  }
  res.json({ success: true, data: updated });
});

/** Releases every reviewed (not yet visible) grade of one assignment at once. */
export const releaseGrades = catchAsync(async (req, res) => {
  const homework = await assignment(req.user, req.params.id, true);
  const pending = await Submission.find({ homeworkId: homework._id, status: 'reviewed' }).select('_id studentId');
  const now = new Date();
  const result = pending.length
    ? await Submission.updateMany({ _id: { $in: pending.map(row => row._id) }, status: 'reviewed' }, { $set: { status: 'released', releasedAt: now } })
    : { modifiedCount: 0 };
  for (const row of pending) {
    await notifyStudentFamily({ studentId: row.studentId, classId: homework.classId, type: 'assignment_grade', id: homework._id, message: `A grade for ${homework.title} is available.`, eventKey: `assignment-grade:${row._id}:${now.toISOString()}` });
  }
  emitUserDataChanged(req.user!._id, { type: 'submission', id: homework._id, classId: homework.classId });
  res.json({ success: true, data: { released: result.modifiedCount } });
});
