import AppError from '../errors/AppError';
import catchAsync from '../utils/catchAsync';
import { assertClass, assertSchool, objectId, sameId } from '../services/access.service';
import { planClasses, previewPlan, runPlan } from '../services/purge.service';
import { parsePeriod } from './class.controller';
import { Audit } from '../models/audit.model';
import { Class } from '../models/class.model';
import { Homework } from '../models/homework.model';
import { Lesson } from '../models/lesson.model';
import { ParentsChild } from '../models/parentsChild.model';
import { Quiz } from '../models/quiz.model';
import { StuAssignToClass } from '../models/stuAssignToClass.model';
import { User } from '../models/user.model';

// Class management for the platform admin (all schools) and a school
// administrator (own school only). The router allows only those two roles.
const MAX_BULK = 100;
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const teacherFields = { path: 'teacherId', select: 'username Id email avatar schoolId', populate: { path: 'schoolId', select: 'name' } };

const shape = (cls: any, studentCount: number) => ({
  _id: cls._id, grade: cls.grade, subject: cls.subject, section: cls.section ?? '', schedule: cls.schedule ?? '', period: cls.period ?? null,
  createdAt: cls.created_at ?? null, studentCount,
  teacher: cls.teacherId ? { _id: cls.teacherId._id, name: cls.teacherId.username, Id: cls.teacherId.Id, email: cls.teacherId.email ?? '', image: cls.teacherId.avatar?.url ?? '' } : null,
  school: cls.teacherId?.schoolId ? { _id: cls.teacherId.schoolId._id, name: cls.teacherId.schoolId.name } : null,
});

/** GET /class-admin?q=&grade=&subject=&schoolId=&teacherId=&page=&limit= */
export const listManagedClasses = catchAsync(async (req, res) => {
  const actor = req.user as any;
  const conditions: any[] = [];
  const schoolId = actor.role === 'admin' ? (req.query.schoolId ? objectId(req.query.schoolId, 'school ID') : undefined) : actor.schoolId;
  if (actor.role !== 'admin' && !schoolId) throw new AppError(403, 'School access required');
  if (schoolId) conditions.push({ teacherId: { $in: await User.find({ schoolId, type: 'teacher' }).distinct('_id') } });
  if (req.query.teacherId) conditions.push({ teacherId: objectId(req.query.teacherId, 'teacher ID') });
  if (req.query.grade !== undefined && req.query.grade !== '') {
    const grade = Number(req.query.grade);
    if (!Number.isInteger(grade)) throw new AppError(400, 'Choose a valid grade');
    conditions.push({ grade });
  }
  const subject = String(req.query.subject ?? '').trim().slice(0, 80);
  if (subject) conditions.push({ subject: { $regex: literal(subject), $options: 'i' } });
  const q = String(req.query.q ?? '').trim().slice(0, 100);
  if (q) {
    const match = { $regex: literal(q), $options: 'i' };
    const teachers = await User.find({ type: 'teacher', $or: [{ username: match }, { Id: match }, { email: match }] }).distinct('_id');
    const grade = Number(q.replace(/^grade\s*/i, ''));
    conditions.push({ $or: [{ subject: match }, { section: match }, { teacherId: { $in: teachers } }, ...(Number.isInteger(grade) ? [{ grade }] : [])] });
  }
  const filter = conditions.length ? { $and: conditions } : {};
  const limit = Math.min(100, Math.max(1, Math.trunc(Number(req.query.limit)) || 20));
  const total = await Class.countDocuments(filter);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(totalPages, Math.max(1, Math.trunc(Number(req.query.page)) || 1));
  const rows: any[] = await Class.find(filter).sort({ grade: 1, subject: 1, section: 1, _id: 1 }).skip((page - 1) * limit).limit(limit).populate(teacherFields).lean();
  const counts = await StuAssignToClass.aggregate([{ $match: { classId: { $in: rows.map((row) => row._id) } } }, { $group: { _id: '$classId', count: { $sum: 1 } } }]);
  const countOf = new Map(counts.map((row: any) => [String(row._id), row.count]));
  res.json({ success: true, data: rows.map((row) => shape(row, countOf.get(String(row._id)) ?? 0)), meta: { page, limit, total, totalPages } });
});

/** GET /class-admin/:id : the class, its teacher, students and their parents. */
export const managedClassDetail = catchAsync(async (req, res) => {
  const id = objectId(req.params.id, 'class ID');
  await assertClass(req.user, id);
  const cls: any = await Class.findById(id).populate(teacherFields).lean();
  const enrollments: any[] = await StuAssignToClass.find({ classId: id }).populate('studentId', 'username Id email gradeLevel avatar state').lean();
  const present = enrollments.filter((row) => row.studentId);
  const links: any[] = await ParentsChild.find({ childId: { $in: present.map((row) => row.studentId._id) } }).populate('parentId', 'username Id email phoneNumber').lean();
  const [assignments, assessments, lessons] = await Promise.all([Homework.countDocuments({ classId: id }), Quiz.countDocuments({ classId: id }), Lesson.countDocuments({ classId: id })]);
  res.json({ success: true, data: {
    ...shape(cls, present.length),
    counts: { assignments, assessments, lessons },
    students: present.map((row) => ({
      enrollmentId: row._id, _id: row.studentId._id, name: row.studentId.username, Id: row.studentId.Id, email: row.studentId.email ?? '',
      gradeLevel: row.studentId.gradeLevel ?? null, state: row.studentId.state, image: row.studentId.avatar?.url ?? '',
      parents: links.filter((link) => link.parentId && sameId(link.childId, row.studentId)).map((link) => ({ _id: link.parentId._id, name: link.parentId.username, Id: link.parentId.Id, email: link.parentId.email ?? '', phone: link.parentId.phoneNumber ?? '' })),
    })),
  } });
});

/** GET /class-admin/:id/options : teachers who could take the class, and same-grade students not in it. */
export const managedClassOptions = catchAsync(async (req, res) => {
  const id = objectId(req.params.id, 'class ID');
  await assertClass(req.user, id);
  const cls: any = await Class.findById(id).populate('teacherId', 'schoolId').lean();
  const schoolId = cls.teacherId?.schoolId;
  if (!schoolId) return void res.json({ success: true, data: { teachers: [], students: [] } });
  const enrolled = await StuAssignToClass.find({ classId: id }).distinct('studentId');
  const [teachers, students]: any[][] = await Promise.all([
    User.find({ schoolId, type: 'teacher', role: 'user', state: 'active' }).select('username Id').sort({ username: 1 }).lean(),
    User.find({ schoolId, type: 'student', role: 'user', state: 'active', gradeLevel: cls.grade, _id: { $nin: enrolled } }).select('username Id').sort({ username: 1 }).lean(),
  ]);
  const option = (row: any) => ({ _id: row._id, name: row.username, Id: row.Id });
  res.json({ success: true, data: { teachers: teachers.map(option), students: students.map(option) } });
});

/** PATCH /class-admin/:id : details, or hand the class to another teacher in the same school. */
export const updateManagedClass = catchAsync(async (req, res) => {
  const cls: any = await assertClass(req.user, objectId(req.params.id, 'class ID'), true);
  const body = req.body ?? {};
  if (body.grade !== undefined) {
    const grade = Number(body.grade);
    if (body.grade === '' || !Number.isInteger(grade) || grade < 0 || grade > 12) throw new AppError(400, 'Choose a grade from K (0) to 12');
    cls.grade = grade;
  }
  if (body.subject !== undefined) {
    if (typeof body.subject !== 'string' || !body.subject.trim() || body.subject.length > 80) throw new AppError(400, 'Enter a subject');
    cls.subject = body.subject.trim();
  }
  for (const field of ['section', 'schedule'] as const) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== 'string' || body[field].length > 200) throw new AppError(400, `Enter a valid ${field}`);
    cls[field] = body[field].trim();
  }
  const period = parsePeriod(body.period);
  if (period !== undefined) cls.period = period ?? undefined;
  if (body.teacherId !== undefined && !sameId(body.teacherId, cls.teacherId)) {
    const teacher: any = await User.findOne({ _id: objectId(body.teacherId, 'teacher ID'), type: 'teacher', role: 'user' });
    if (!teacher) throw new AppError(404, 'Teacher not found');
    const current: any = await User.findById(cls.teacherId).select('schoolId');
    assertSchool(req.user, teacher.schoolId);
    if (!sameId(teacher.schoolId, current?.schoolId)) throw new AppError(400, 'Choose a teacher from the same school');
    // Lessons, grades and submissions follow the class; assessments also name their teacher.
    await Quiz.updateMany({ classId: cls._id }, { $set: { teacherId: teacher._id } });
    cls.teacherId = teacher._id;
  }
  await cls.save();
  await Audit.create({ actorId: req.user!._id, schoolId: (req.user as any).schoolId, action: 'admin.class.update', resource: String(cls._id) });
  res.json({ success: true, message: 'Class updated', data: cls });
});

const requestedClasses = async (req: any) => {
  const raw = req.body?.ids;
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_BULK) throw new AppError(400, `Choose 1 to ${MAX_BULK} classes`);
  const ids = [...new Set(raw.map((id: unknown) => objectId(id, 'class ID')))];
  // Every class is checked before anything is touched. A class whose teacher
  // account no longer exists has no school, so only the platform admin may clear it.
  for (const id of ids) {
    if (req.user.role !== 'admin') { await assertClass(req.user, id, true); continue; }
    if (!await Class.exists({ _id: id })) throw new AppError(404, 'Class not found');
  }
  return Class.find({ _id: { $in: ids } }).distinct('_id');
};

/** POST /class-admin/delete-preview { ids } : what deleting these classes would remove. */
export const previewClassDeletion = catchAsync(async (req, res) => {
  res.json({ success: true, data: await previewPlan(await planClasses(new Map(), await requestedClasses(req))) });
});

/** POST /class-admin/delete { ids, confirm: "DELETE" } */
export const deleteManagedClasses = catchAsync(async (req, res) => {
  const ids = await requestedClasses(req);
  if (req.body.confirm !== 'DELETE') throw new AppError(400, 'Type DELETE to confirm');
  const deleted = await runPlan(await planClasses(new Map(), ids));
  await Audit.create({ actorId: req.user!._id, schoolId: (req.user as any).schoolId, action: 'admin.class.delete', resource: ids.map(String).join(','), detail: deleted });
  res.json({ success: true, message: `${ids.length} class${ids.length === 1 ? '' : 'es'} deleted`, data: deleted });
});
