import { Model } from 'mongoose';
import AppError from '../errors/AppError';
import AcademicDocument from '../models/academicDocument.model';
import { AdminAnnouncement } from '../models/adminAnnouncement.model';
import { Announcement } from '../models/announcement.model';
import { Attendance } from '../models/attendance.model';
import { Behavior } from '../models/behavior.model';
import { CallLog } from '../models/callLog.model';
import { Class } from '../models/class.model';
import { GroupWork } from '../models/groupWork.model';
import { GuardianInvitation } from '../models/guardianInvitation.model';
import { Homework } from '../models/homework.model';
import { Lesson } from '../models/lesson.model';
import { LibraryResource } from '../models/libraryResource.model';
import { LibrarySave } from '../models/librarySave.model';
import { Message } from '../models/message.model';
import { Notification } from '../models/notification.model';
import { ParentsChild } from '../models/parentsChild.model';
import { Quiz } from '../models/quiz.model';
import { QuizQA } from '../models/quizQA.model';
import { QuizResult } from '../models/quizResult.model';
import { Room } from '../models/room.model';
import { StuAssignToClass } from '../models/stuAssignToClass.model';
import { Submission } from '../models/submission.model';
import { TeacherBehaviorReport } from '../models/teacherBehaviorReport.model';
import { TeacherResource } from '../models/teacherResource.model';
import { User } from '../models/user.model';
import { disconnectUser } from './realtime.service';

/**
 * Permanent deletion with everything that belongs to the deleted records.
 *
 * Records are removed children-first and the parent (class, account) last, so
 * a run that is interrupted can simply be repeated: nothing is left pointing
 * at a parent that no longer exists. Admin and administrator accounts,
 * schools, districts, settings, Learning Tips and shared Resource Library items
 * are never part of a plan; private library items and bookmarks go with their owner.
 */
const ORDER: [string, Model<any>, string][] = [
  ['quizResults', QuizResult as any, 'Assessment results'],
  ['quizQuestions', QuizQA as any, 'Assessment questions'],
  ['quizzes', Quiz as any, 'Assessments'],
  ['submissions', Submission as any, 'Submissions and grades'],
  ['resources', TeacherResource as any, 'Class resources and homework help'],
  ['homework', Homework as any, 'Assignments and homework'],
  ['groupWork', GroupWork as any, 'Group work'],
  ['announcements', Announcement as any, 'Class announcements'],
  ['adminAnnouncements', AdminAnnouncement as any, 'Admin announcements'],
  ['lessons', Lesson as any, 'Lessons'],
  ['documents', AcademicDocument as any, 'Academic documents'],
  ['behavior', Behavior as any, 'Behavior records'],
  ['teacherReports', TeacherBehaviorReport as any, 'Teacher reports'],
  ['attendance', Attendance as any, 'Attendance records'],
  ['callLogs', CallLog as any, 'Call history'],
  ['messages', Message as any, 'Messages'],
  ['rooms', Room as any, 'Conversations'],
  ['notifications', Notification as any, 'Notifications'],
  ['enrollments', StuAssignToClass as any, 'Class enrollments'],
  ['familyLinks', ParentsChild as any, 'Parent-student links'],
  ['invitations', GuardianInvitation as any, 'Parent invitations'],
  ['librarySaves', LibrarySave as any, 'Saved library items'],
  ['privateLibrary', LibraryResource as any, 'Private library items'],
  ['classes', Class as any, 'Classes'],
  ['users', User as any, 'Accounts'],
];

export type PurgePlan = Map<string, any[]>;
export type PurgeCount = { key: string; label: string; count: number };

const add = (plan: PurgePlan, key: string, filter: any) => {
  plan.set(key, [...(plan.get(key) ?? []), filter]);
};
const oneOf = (ids: any[]) => ({ $in: ids });

const addQuizzes = async (plan: PurgePlan, filter: any) => {
  const quizIds = await Quiz.find(filter).distinct('_id');
  if (!quizIds.length) return;
  add(plan, 'quizResults', { quizId: oneOf(quizIds) });
  add(plan, 'quizQuestions', { quizId: oneOf(quizIds) });
  add(plan, 'quizzes', { _id: oneOf(quizIds) });
};
const addHomework = async (plan: PurgePlan, filter: any) => {
  const homeworkIds = await Homework.find(filter).distinct('_id');
  if (!homeworkIds.length) return;
  add(plan, 'submissions', { homeworkId: oneOf(homeworkIds) });
  add(plan, 'resources', { homeworkId: oneOf(homeworkIds) });
  add(plan, 'homework', { _id: oneOf(homeworkIds) });
};
const addRooms = (plan: PurgePlan, roomIds: any[]) => {
  if (!roomIds.length) return;
  add(plan, 'callLogs', { roomId: oneOf(roomIds) });
  add(plan, 'messages', { roomId: oneOf(roomIds) });
  add(plan, 'rooms', { _id: oneOf(roomIds) });
};

export const planClasses = async (plan: PurgePlan, classIds: any[]) => {
  if (!classIds.length) return plan;
  const inClass = { classId: oneOf(classIds) };
  await addQuizzes(plan, inClass);
  await addHomework(plan, inClass);
  for (const key of ['submissions', 'resources', 'groupWork', 'announcements', 'lessons', 'documents', 'behavior', 'attendance', 'enrollments', 'notifications']) {
    add(plan, key, inClass);
  }
  add(plan, 'classes', { _id: oneOf(classIds) });
  return plan;
};

export const planUsers = async (plan: PurgePlan, userIds: any[]) => {
  // Whatever ids are passed in, only teacher/parent/student accounts qualify.
  const users = await User.find({ _id: oneOf(userIds), role: 'user' }).select('type').lean();
  if (!users.length) return plan;
  const idsOf = (type: string) => users.filter((user: any) => user.type === type).map((user: any) => user._id);
  const [students, teachers, parents] = [idsOf('student'), idsOf('teacher'), idsOf('parent')];
  const all = users.map((user: any) => user._id);

  if (students.length) {
    const own = { studentId: oneOf(students) };
    for (const key of ['quizResults', 'submissions', 'resources', 'lessons', 'documents', 'behavior', 'enrollments']) add(plan, key, own);
    add(plan, 'attendance', { userId: oneOf(students) });
    add(plan, 'familyLinks', { childId: oneOf(students) });
    add(plan, 'invitations', { childId: oneOf(students) });
    add(plan, 'notifications', { studentId: oneOf(students) });
    // Work targeted at a deleted student keeps the stale id on purpose:
    // an empty target list would mean "assigned to the whole class".
  }
  if (teachers.length) {
    await planClasses(plan, await Class.find({ teacherId: oneOf(teachers) }).distinct('_id'));
    await addQuizzes(plan, { teacherId: oneOf(teachers) });
    await addHomework(plan, { userId: oneOf(teachers) });
    const own = { teacherId: oneOf(teachers) };
    for (const key of ['lessons', 'resources', 'announcements', 'teacherReports', 'behavior', 'documents']) add(plan, key, own);
  }
  if (parents.length) {
    add(plan, 'familyLinks', { parentId: oneOf(parents) });
    add(plan, 'invitations', { usedBy: oneOf(parents) });
  }
  // One-to-one chats go with the account; group chats keep running without it.
  addRooms(plan, await Room.find({ type: 'direct', 'participants.userId': oneOf(all) }).distinct('_id'));
  add(plan, 'notifications', { to: oneOf(all) });
  add(plan, 'librarySaves', { userId: oneOf(all) });
  add(plan, 'privateLibrary', { createdBy: oneOf(all), visibility: 'private' });
  add(plan, 'users', { _id: oneOf(all), role: 'user' });
  return plan;
};

export const RESET_SCOPES = ['grades', 'assignments', 'assessments', 'messages', 'announcements', 'activity', 'classes', 'students', 'parents', 'teachers'] as const;
export type ResetScope = (typeof RESET_SCOPES)[number];

/** Builds the plan for a platform-wide reset, or for one school when schoolId is given. */
export const planReset = async (scopes: ResetScope[], schoolId?: any): Promise<PurgePlan> => {
  const plan: PurgePlan = new Map();
  const has = (scope: ResetScope) => scopes.includes(scope);
  const usersOf = (type?: string) => User.find({ role: 'user', ...(type ? { type } : {}), ...(schoolId ? { schoolId } : {}) }).distinct('_id');
  const classIds = schoolId
    ? await Class.find({ teacherId: oneOf(await usersOf('teacher')) }).distinct('_id')
    : await Class.find().distinct('_id');
  const inScope = schoolId ? { classId: oneOf(classIds) } : {};

  if (has('grades')) {
    add(plan, 'submissions', inScope);
    add(plan, 'quizResults', schoolId ? { quizId: oneOf(await Quiz.find(inScope).distinct('_id')) } : {});
  }
  if (has('assignments')) {
    if (!schoolId) add(plan, 'submissions', {});
    await addHomework(plan, inScope);
    add(plan, 'groupWork', inScope);
  }
  if (has('assessments')) {
    if (!schoolId) { add(plan, 'quizResults', {}); add(plan, 'quizQuestions', {}); }
    await addQuizzes(plan, inScope);
  }
  if (has('messages')) {
    if (schoolId) addRooms(plan, await Room.find({ 'participants.userId': oneOf(await usersOf()) }).distinct('_id'));
    else for (const key of ['callLogs', 'messages', 'rooms']) add(plan, key, {});
  }
  if (has('announcements')) {
    add(plan, 'announcements', inScope);
    // Admin announcements span schools, so only a platform reset clears them.
    if (!schoolId) add(plan, 'adminAnnouncements', {});
  }
  if (has('activity')) {
    add(plan, 'attendance', inScope);
    add(plan, 'behavior', schoolId ? { studentId: oneOf(await usersOf('student')) } : {});
    add(plan, 'teacherReports', schoolId ? { schoolId } : {});
    add(plan, 'notifications', schoolId ? { to: oneOf(await usersOf()) } : {});
  }
  if (has('classes')) {
    await planClasses(plan, classIds);
    if (!schoolId) add(plan, 'enrollments', {});
  }
  for (const type of ['student', 'parent', 'teacher'] as const) {
    if (has(`${type}s`)) await planUsers(plan, await usersOf(type));
  }
  return plan;
};

const filterFor = (key: string, filters: any[]) => {
  const merged = filters.some((filter) => !Object.keys(filter).length) ? {} : { $or: filters };
  // Last line of defence: no plan can ever remove an admin or administrator.
  return key === 'users' ? { $and: [{ role: 'user' }, merged] } : merged;
};

export const previewPlan = async (plan: PurgePlan): Promise<PurgeCount[]> => {
  const rows = await Promise.all(ORDER.filter(([key]) => plan.has(key)).map(async ([key, model, label]) => ({
    key, label, count: await model.countDocuments(filterFor(key, plan.get(key)!)),
  })));
  return rows.filter((row) => row.count > 0);
};

let running = false;
export const runPlan = async (plan: PurgePlan): Promise<PurgeCount[]> => {
  if (running) throw new AppError(409, 'Another deletion is still running. Please wait for it to finish.');
  running = true;
  try {
    const deleted: PurgeCount[] = [];
    const userIds: any[] = plan.has('users') ? await User.find(filterFor('users', plan.get('users')!)).distinct('_id') : [];
    for (const [key, model, label] of ORDER) {
      if (!plan.has(key)) continue;
      const { deletedCount } = await model.deleteMany(filterFor(key, plan.get(key)!));
      if (deletedCount) deleted.push({ key, label, count: deletedCount });
    }
    if (userIds.length) {
      await Room.updateMany({ 'participants.userId': oneOf(userIds) }, { $pull: { participants: { userId: oneOf(userIds) } } } as any);
      userIds.forEach((id) => disconnectUser(String(id)));
    }
    return deleted;
  } finally { running = false; }
};
