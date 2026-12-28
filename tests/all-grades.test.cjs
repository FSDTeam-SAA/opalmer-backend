const { test } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node/register/transpile-only');
const { User } = require('../src/models/user.model');
const { ParentsChild } = require('../src/models/parentsChild.model');
const { StuAssignToClass } = require('../src/models/stuAssignToClass.model');
const { Class } = require('../src/models/class.model');
const { Homework } = require('../src/models/homework.model');
const { Quiz } = require('../src/models/quiz.model');
const { QuizResult } = require('../src/models/quizResult.model');
const { Submission } = require('../src/models/submission.model');
const { Lesson } = require('../src/models/lesson.model');
const { buildAllGradeRows, summarizeAllGrades, getAllGrades } = require('../src/controllers/allGrades.controller');

const parent = { _id: '507f1f77bcf86cd799439101', type: 'parent', role: 'user', isActive: true, schoolId: '507f1f77bcf86cd799439102' };
const maya = { _id: '507f1f77bcf86cd799439103', username: 'Maya', type: 'student', role: 'user', isActive: true, schoolId: parent.schoolId };
const jordan = { ...maya, _id: '507f1f77bcf86cd799439104', username: 'Jordan' };
const math = '507f1f77bcf86cd799439105';
const science = '507f1f77bcf86cd799439106';
const lesson = '507f1f77bcf86cd799439107';

async function patched(entries, fn) {
  const originals = entries.map(([obj, key]) => obj[key]);
  entries.forEach(([obj, key, value]) => { obj[key] = value; });
  try { await fn(); } finally { entries.forEach(([obj, key], i) => { obj[key] = originals[i]; }); }
}
async function invoke(user, query) {
  const req = { user, headers: {}, method: 'GET', params: {}, query, body: {} };
  const result = {};
  const res = { status(n) { result.status = n; return this; }, json(body) { result.body = body; return this; } };
  await getAllGrades(req, res, (error) => { result.error = error; });
  return result;
}
const lean = (rows) => ({ select() { return this; }, populate() { return this; }, lean: async () => rows });

test('all grades rows cover assignments, homework and assessments with status and release rules', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  const rows = buildAllGradeRows({
    now,
    classes: [{ _id: math, subject: 'Math' }],
    homework: [
      { _id: 'a1', classId: math, title: 'Fractions worksheet', kind: 'assignment', dueDate: '2026-12-10', created_at: '2026-12-01', pointsPossible: 50, lessonId: { _id: lesson, title: 'Fractions', lessonDate: '2026-12-01' } },
      { _id: 'h1', classId: math, title: 'Reading log', kind: 'homework', dueDate: '2026-12-15', assignedDate: '2026-12-12' },
      { _id: 'h2', classId: math, title: 'Spelling', kind: 'homework', dueDate: '2026-12-30', assignedDate: '2026-12-19' },
      { _id: 'a2', classId: math, title: 'Legacy row without kind', dueDate: '2026-12-18', created_at: '2026-12-11' },
    ],
    submissions: [
      { homeworkId: 'a1', status: 'released', score: 45, submittedAt: '2026-12-12' },
      { homeworkId: 'a2', status: 'reviewed', score: 9 },
    ],
    quizzes: [{ _id: 'q1', classId: math, title: 'Unit quiz', created_at: '2026-12-05' }, { _id: 'q2', classId: math, title: 'Pending quiz', created_at: '2026-12-06' }],
    results: [
      { quizId: 'q1', score: 8, percentage: 80, gradeStatus: 'released', progress: { status: 'completed', totalQuestions: 10 } },
      { quizId: 'q2', score: 3, percentage: 30, gradeStatus: 'pending_review', progress: { status: 'completed', totalQuestions: 10 } },
    ],
  });
  const byId = Object.fromEntries(rows.map((row) => [row.itemId, row]));
  assert.deepEqual(rows.map((row) => row.itemId), ['h2', 'h1', 'a2', 'q2', 'q1', 'a1'], 'newest first');
  assert.equal(byId.a1.kind, 'assignment');
  assert.equal(byId.a1.status, 'graded');
  assert.equal(byId.a1.percentage, 90);
  assert.equal(byId.a1.score, 45);
  assert.equal(byId.a1.pointsPossible, 50);
  assert.equal(byId.a1.late, true, 'submitted after the due date is shown as late');
  assert.equal(byId.a1.lesson.title, 'Fractions');
  assert.equal(byId.a1.subject, 'Math');
  assert.equal(byId.h1.kind, 'homework');
  assert.equal(byId.h1.status, 'missing');
  assert.equal(byId.h2.status, 'not_started');
  assert.equal(byId.a2.kind, 'assignment', 'rows without kind stay assignments');
  assert.equal(byId.a2.status, 'submitted');
  assert.equal(byId.a2.score, null, 'unreleased scores stay hidden');
  assert.equal(byId.q1.kind, 'assessment');
  assert.equal(byId.q1.percentage, 80);
  assert.equal(byId.q2.status, 'submitted');
  assert.equal(byId.q2.percentage, null);
  const summary = summarizeAllGrades(rows);
  assert.equal(summary.average, 85);
  assert.equal(summary.graded, 2);
  assert.equal(summary.missing, 1);
});

test('a student cannot read another student\'s grades', async () => {
  await patched([[User, 'findById', async () => { throw Error('must not be read'); }]], async () => {
    const result = await invoke(maya, { studentId: jordan._id });
    assert.equal(result.error?.statusCode, 403);
  });
});

test('a parent cannot read a child who is not linked to them', async () => {
  await patched([
    [ParentsChild, 'exists', async () => null],
    [User, 'findById', async () => { throw Error('must not be read'); }],
  ], async () => {
    const result = await invoke(parent, { studentId: jordan._id });
    assert.equal(result.error?.statusCode, 403);
    const missing = await invoke(parent, {});
    assert.equal(missing.error?.statusCode, 400);
  });
});

test('teachers use the gradebook instead of this endpoint', async () => {
  const result = await invoke({ ...maya, type: 'teacher' }, { studentId: maya._id });
  assert.equal(result.error?.statusCode, 403);
});

test('a parent sees a linked child\'s table, limited to enrolled classes', async () => {
  let homeworkFilter;
  await patched([
    [ParentsChild, 'exists', async () => ({})],
    [User, 'findById', async () => maya],
    [StuAssignToClass, 'find', () => ({ distinct: async () => [math] })],
    [Class, 'find', () => lean([{ _id: math, subject: 'Math', grade: 5 }])],
    [Homework, 'find', (filter) => { homeworkFilter = filter; return lean([{ _id: 'h1', classId: math, title: 'Reading log', kind: 'homework', lessonId: lesson, assignedDate: '2026-12-12' }]); }],
    [Quiz, 'find', () => lean([])],
    [Lesson, 'find', () => lean([{ _id: lesson, title: 'Main idea', lessonDate: '2026-12-12' }])],
    [Submission, 'find', () => lean([])],
    [QuizResult, 'find', () => lean([])],
  ], async () => {
    const ok = await invoke(parent, { studentId: maya._id, kind: 'homework' });
    assert.equal(ok.error, undefined);
    assert.equal(ok.status, 200);
    const data = ok.body.data;
    assert.equal(data.rows.length, 1);
    assert.equal(data.rows[0].kind, 'homework');
    assert.equal(data.rows[0].lesson.title, 'Main idea');
    assert.equal(data.lessons[0].title, 'Main idea');
    assert.equal(homeworkFilter.kind, 'homework');
    assert.deepEqual(homeworkFilter.classId.$in, [math]);
    assert.notEqual(homeworkFilter.status, undefined, 'drafts are excluded');

    const other = await invoke(parent, { studentId: maya._id, classId: science });
    assert.equal(other.error?.statusCode, 403, 'a class the child is not enrolled in is refused');
  });
});
