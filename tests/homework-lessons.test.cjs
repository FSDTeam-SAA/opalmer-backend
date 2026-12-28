// Client (Dec 25): Daily Lessons, Assignments and Homework as separate
// sections, assignment history filters, lesson archiving that keeps linked
// work, the homework AI prompt and late work from absent students.
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node/register/transpile-only');
const { User } = require('../src/models/user.model');
const { Class } = require('../src/models/class.model');
const { Homework } = require('../src/models/homework.model');
const { Lesson } = require('../src/models/lesson.model');
const { Submission } = require('../src/models/submission.model');
const { StuAssignToClass } = require('../src/models/stuAssignToClass.model');
const notifications = require('../src/sockets/notification.service');
const { openai } = require('../src/config/openai.config');
const hw = require('../src/controllers/homeWork.controller');
const lessons = require('../src/controllers/lesson.controller').default;
const { presentLesson } = require('../src/controllers/lesson.controller');
const { saveSubmission, isLate } = require('../src/controllers/submission.controller');

const ids = {
  teacher: '507f1f77bcf86cd799439021', other: '507f1f77bcf86cd799439022',
  school: '507f1f77bcf86cd799439023', class: '507f1f77bcf86cd799439024',
  otherClass: '507f1f77bcf86cd799439025', lesson: '507f1f77bcf86cd799439026',
  student: '507f1f77bcf86cd799439027', homework: '507f1f77bcf86cd799439028',
};
const teacher = { _id: ids.teacher, type: 'teacher', role: 'user', schoolId: ids.school, isActive: true };
const otherTeacher = { ...teacher, _id: ids.other };
const student = { _id: ids.student, type: 'student', role: 'user', schoolId: ids.school, isActive: true };
const classRow = { _id: ids.class, teacherId: ids.teacher, subject: 'Math', grade: 4 };

function patch(object, key, value, restores) {
  const original = object[key]; object[key] = value; restores.push(() => { object[key] = original; });
}
async function withPatches(fn) {
  const restores = [];
  try { await fn((object, key, value) => patch(object, key, value, restores)); }
  finally { restores.reverse().forEach(restore => restore()); }
}
async function invoke(handler, req) {
  let error, body, status = 200;
  const res = { status(value) { status = value; return this; }, json(value) { body = value; return this; } };
  await handler({ query: {}, params: {}, body: {}, user: teacher, headers: {}, ...req }, res, value => { error = value; });
  return { error, body, status };
}
/** Captures the filter passed to Model.find and resolves with [rows]. */
function findChain(rows, capture) {
  return filter => {
    capture.filter = filter;
    const query = {
      populate(arg) { (capture.populate ??= []).push(arg); return this; },
      sort(arg) { capture.sort = arg; return this; },
      then(resolve, reject) { return Promise.resolve(rows).then(resolve, reject); },
    };
    return query;
  };
}

test('links accept a multipart JSON string, tag YouTube and reject unsafe URLs', () => {
  const links = hw.parseLinks(JSON.stringify([
    { url: 'https://www.youtube.com/watch?v=abc', title: 'Video' },
    { url: 'https://youtu.be/xyz' },
    'https://example.com/worksheet',
    'https://example.com/worksheet',
  ]));
  assert.deepEqual(links.map(link => link.kind), ['youtube', 'youtube', 'link']);
  assert.equal(links[0].title, 'Video');
  for (const bad of ['javascript:alert(1)', 'ftp://example.com/x', 'https://user:pw@example.com', 'not a url']) {
    assert.throws(() => hw.parseLinks([bad]), error => error.statusCode === 400);
  }
  const many = Array.from({ length: 21 }, (_, i) => `https://example.com/${i}`);
  assert.throws(() => hw.parseLinks(many), error => error.statusCode === 400);
  assert.throws(() => hw.parseKind('quiz'), error => error.statusCode === 400);
  assert.equal(hw.parseKind(undefined, 'assignment'), 'assignment');
});

test('legacy rows keep their created date: assignedDate and lessonDate are not defaulted on read', () => {
  const created = new Date('2025-09-01T12:00:00Z');
  const legacy = Homework.hydrate({ _id: ids.homework, title: 'Old', created_at: created });
  assert.equal(legacy.assignedDate, undefined);
  assert.equal(legacy.kind, 'assignment');
  assert.equal(hw.presentHomework(legacy).assignedDate.toISOString(), created.toISOString());
  const oldLesson = Lesson.hydrate({ _id: ids.lesson, title: 'Old lesson', note: 'Legacy note', created_at: created });
  assert.equal(oldLesson.lessonDate, undefined);
  assert.equal(presentLesson(oldLesson).lessonDate.toISOString(), created.toISOString());
});

test('new homework and lessons get the automatically populated date', async () => {
  const homework = new Homework({ classId: ids.class, userId: ids.teacher, title: 'Read', kind: 'homework' });
  await homework.validate();
  assert.ok(homework.assignedDate instanceof Date);
  const lesson = new Lesson({ title: 'Fractions', summary: 'Halves' });
  await lesson.validate();
  assert.ok(lesson.lessonDate instanceof Date);
});

test('create stores kind, lesson, assigned date and links sent as multipart strings', async () => {
  await withPatches(async set => {
    let created, notified;
    set(Class, 'findById', async () => classRow);
    set(User, 'findById', async () => teacher);
    set(Lesson, 'findById', async () => ({ _id: ids.lesson, classId: ids.class }));
    set(Homework, 'create', async data => { created = data; return { ...data, _id: ids.homework, status: 'published' }; });
    set(notifications, 'notifyClass', async value => { notified = value; });
    const result = await invoke(hw.createHomework, { body: {
      classId: ids.class, userId: ids.teacher, title: 'Practice', description: 'Do 1-10',
      kind: 'homework', lessonId: ids.lesson, assignedDate: '2026-12-20T00:00:00.000Z',
      links: JSON.stringify([{ url: 'https://youtu.be/abc' }, { url: 'https://example.com', title: 'Site' }]),
    } });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 201);
    assert.equal(created.kind, 'homework');
    assert.equal(created.lessonId, ids.lesson);
    assert.equal(created.assignedDate.toISOString(), '2026-12-20T00:00:00.000Z');
    assert.deepEqual(created.links.map(link => link.kind), ['youtube', 'link']);
    assert.match(notified.message, /^New homework: /);
    assert.equal(result.body.data.kind, 'homework');
  });
});

test('create defaults to an assignment dated today and refuses a lesson from another class', async () => {
  await withPatches(async set => {
    let created = null;
    set(Class, 'findById', async () => classRow);
    set(User, 'findById', async () => teacher);
    set(Homework, 'create', async data => { created = data; return { ...data, _id: ids.homework, status: 'published' }; });
    set(notifications, 'notifyClass', async () => {});
    let result = await invoke(hw.createHomework, { body: { classId: ids.class, userId: ids.teacher, title: 'Plain' } });
    assert.equal(result.error, undefined);
    assert.equal(created.kind, 'assignment');
    assert.ok(Date.now() - created.assignedDate.getTime() < 60_000);
    assert.deepEqual(created.links, []);
    created = null;
    set(Lesson, 'findById', async () => ({ _id: ids.lesson, classId: ids.otherClass }));
    result = await invoke(hw.createHomework, { body: { classId: ids.class, userId: ids.teacher, title: 'X', lessonId: ids.lesson } });
    assert.equal(result.error.statusCode, 400);
    assert.equal(created, null);
  });
});

test('an assignment can be created without a Daily Lesson (no lessonId or an empty one)', async () => {
  await withPatches(async set => {
    const created = [];
    let lessonLookups = 0;
    set(Class, 'findById', async () => classRow);
    set(User, 'findById', async () => teacher);
    set(Lesson, 'findById', async () => { lessonLookups++; return null; });
    set(Homework, 'create', async data => { created.push(data); return { ...data, _id: ids.homework, status: 'published' }; });
    set(notifications, 'notifyClass', async () => {});
    for (const lessonId of [undefined, '', 'null']) {
      const body = { classId: ids.class, userId: ids.teacher, title: 'Exit ticket', kind: 'assignment' };
      if (lessonId !== undefined) body.lessonId = lessonId;
      const result = await invoke(hw.createHomework, { body });
      assert.equal(result.error, undefined, String(lessonId));
      assert.equal(result.status, 201);
      assert.equal(result.body.data.kind, 'assignment');
      assert.equal(result.body.data.lessonId, null);
    }
    assert.equal(created.length, 3);
    assert.ok(created.every(row => !('lessonId' in row)));
    assert.equal(lessonLookups, 0);
  });
});

test('assignment, homework and submission uploads accept HEIC/HEIF and still reject other types', () => {
  const { uploadAllowed } = require('../src/middlewares/multer.middleware');
  for (const [name, mime] of [
    ['a.pdf', 'application/pdf'], ['b.jpg', 'image/jpeg'], ['c.png', 'image/png'],
    ['d.heic', 'image/heic'], ['e.HEIF', 'image/heif'], ['f.heic', 'application/octet-stream'],
    ['g.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'], ['h.doc', 'application/msword'],
    ['i.ppt', 'application/vnd.ms-powerpoint'],
  ]) assert.equal(uploadAllowed({ originalname: name, mimetype: mime }), true, name);
  for (const [name, mime] of [
    ['x.exe', 'application/octet-stream'], ['y.svg', 'image/svg+xml'], ['z.html', 'text/html'],
    ['w.pdf', 'text/html'], ['v.heic', 'text/plain'], ['u.gif', 'image/gif'],
  ]) assert.equal(uploadAllowed({ originalname: name, mimetype: mime }), false, name);
  // Both the teacher create route and the student submission route use this filter.
  const fs = require('node:fs');
  const routes = fs.readFileSync(require.resolve('../src/routes/homeWork.routes.ts'), 'utf8');
  assert.match(routes, /\/:id\/submission'.*upload\.array\('files', 10\)/);
  assert.match(routes, /import \{[^}]*\bupload\b[^}]*\} from ['"]\.\.\/middlewares\/multer\.middleware['"]/);
});

test('class list filters by kind, lesson, date range, search and archive, newest first', async () => {
  await withPatches(async set => {
    const capture = {};
    const rows = [
      { _id: 'a', title: 'Old legacy', created_at: new Date('2026-01-01') },
      { _id: 'b', title: 'Newest', kind: 'homework', assignedDate: new Date('2026-12-20'), created_at: new Date('2026-01-02') },
      { _id: 'c', title: 'Middle', kind: 'assignment', assignedDate: new Date('2026-06-01'), created_at: new Date('2026-06-01') },
    ];
    set(Homework, 'find', findChain(rows, capture));
    const result = await invoke(hw.getHomeworkByClass, { params: { classId: ids.class }, query: {
      kind: 'homework', lessonId: ids.lesson, from: '2026-12-01', to: '2026-12-31', q: 'frac(tions', archived: 'false',
    } });
    assert.equal(result.error, undefined);
    assert.deepEqual(result.body.data.map(row => row._id), ['b', 'c', 'a']);
    assert.equal(result.body.data[2].kind, 'assignment');
    assert.equal(result.body.data[2].assignedDate.toISOString(), rows[0].created_at.toISOString());
    const { filter } = capture;
    assert.equal(filter.archived, false);
    assert.deepEqual(filter.$and[0], { kind: 'homework' });
    assert.deepEqual(filter.$and[1], { lessonId: ids.lesson });
    const range = filter.$and[2].$or[0].assignedDate;
    assert.equal(range.$gte.toISOString(), '2026-12-01T00:00:00.000Z');
    assert.equal(range.$lte.toISOString(), '2026-12-31T23:59:59.999Z');
    assert.ok(filter.$and[2].$or[1].created_at, 'falls back to created_at for old rows');
    const search = filter.$and[3].$or[0].title;
    assert.ok(search.test('Frac(tions practice'), 'search is case-insensitive and regex-escaped');
    assert.ok(capture.populate.includes('lessonId') || capture.populate.some(p => p === 'lessonId'));
  });
});

test('assignment kind also matches legacy rows, subject matches the class, and students keep their access filter', async () => {
  await withPatches(async set => {
    const capture = {};
    set(Homework, 'find', findChain([], capture));
    set(Class, 'find', () => ({ distinct: async () => [ids.class] }));
    const result = await invoke(hw.getHomeworkByClass, { user: student, params: { classId: ids.class }, query: { kind: 'assignment', subject: 'math' } });
    assert.equal(result.error, undefined);
    assert.deepEqual(capture.filter.$and[0].$or.map(Object.keys).flat(), ['kind', 'kind', 'kind']);
    assert.deepEqual(capture.filter.$and[1], { classId: { $in: [ids.class] } });
    assert.equal(capture.filter.status.$ne, 'draft');
    assert.ok(capture.filter.$or.some(entry => entry.studentIds === ids.student));
    const bad = await invoke(hw.getHomeworkByClass, { params: { classId: ids.class }, query: { kind: 'quiz' } });
    assert.equal(bad.error.statusCode, 400);
    const badDate = await invoke(hw.getHomeworkByClass, { params: { classId: ids.class }, query: { from: 'yesterday-ish' } });
    assert.equal(badDate.error.statusCode, 400);
  });
});

test('user list applies the same filters and populates the class subject', async () => {
  await withPatches(async set => {
    const capture = {};
    set(User, 'findById', async () => student);
    set(StuAssignToClass, 'find', () => ({ distinct: async () => [ids.class] }));
    set(Homework, 'find', findChain([{ _id: 'x', title: 'T', classId: { _id: ids.class, subject: 'Math', grade: 4 }, created_at: new Date() }], capture));
    const result = await invoke(hw.getHomeworkByUser, { user: student, params: { userId: ids.student }, query: { kind: 'homework', archived: 'false' } });
    assert.equal(result.error, undefined);
    assert.deepEqual(capture.filter.$and, [{ kind: 'homework' }]);
    assert.equal(capture.filter.archived, false);
    assert.ok(capture.populate.some(arg => arg === 'classId'));
    assert.equal(result.body.data[0].classId.className, 'Grade 4 Math');
  });
});

test('update accepts the new fields, keeps chosen files and can clear the lesson', async () => {
  await withPatches(async set => {
    let update;
    set(Homework, 'findById', async () => ({ _id: ids.homework, classId: ids.class, kind: 'assignment', file: [
      { url: 'https://cdn/a.pdf', public_id: 'a' }, { url: 'https://cdn/b.png', public_id: 'b' },
    ] }));
    set(Homework, 'findByIdAndUpdate', (id, value) => { update = value; return { populate: async () => ({ _id: id, ...value.$set }) }; });
    const result = await invoke(hw.updateHomework, { params: { id: ids.homework }, body: {
      kind: 'homework', lessonId: '', links: '[{"url":"https://youtube.com/watch?v=1"}]', keepFiles: '["https://cdn/b.png"]',
    } });
    assert.equal(result.error, undefined);
    assert.equal(update.$set.kind, 'homework');
    assert.deepEqual(update.$unset, { lessonId: 1 });
    assert.equal(update.$set.links[0].kind, 'youtube');
    assert.deepEqual(update.$set.file.map(f => f.public_id), ['b']);
  });
});

test('AI draft: teacher of the class only, prompt required, OpenAI mocked', async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-key';
  await withPatches(async set => {
    const calls = [];
    set(openai.chat.completions, 'create', async request => {
      calls.push(request);
      return { choices: [{ message: { content: JSON.stringify({ title: 'Fraction practice', instructions: '1. Shade one half.' }) } }] };
    });
    set(Class, 'findById', async () => classRow);
    set(User, 'findById', () => ({ select: async () => ({ schoolId: ids.school }) }));
    const express = require('express');
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      req.user = { student, other: otherTeacher }[req.headers['x-test-user']] ?? teacher;
      next();
    });
    app.use(require('../src/routes').default);
    app.use((error, req, res, next) => res.status(error.statusCode || 500).json({ message: error.message }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
      const base = 'http://127.0.0.1:' + server.address().port + '/homework/ai-draft';
      const post = (body, who) => fetch(base, { method: 'POST', headers: { 'content-type': 'application/json', ...(who ? { 'x-test-user': who } : {}) }, body: JSON.stringify(body) });
      let response = await post({ classId: ids.class, prompt: 'fractions', kind: 'homework' }, 'student');
      assert.equal(response.status, 403);
      response = await post({ classId: ids.class, prompt: 'fractions', kind: 'homework' }, 'other');
      assert.equal(response.status, 403);
      assert.equal(calls.length, 0, 'OpenAI is never called for unauthorized users');
      response = await post({ classId: ids.class, prompt: '   ', kind: 'homework' });
      assert.equal(response.status, 400);
      response = await post({ classId: ids.class, prompt: 'Halves and quarters practice', kind: 'homework' });
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.deepEqual(body.data, { title: 'Fraction practice', instructions: '1. Shade one half.' });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].model, process.env.OPENAI_MODEL || 'gpt-4o-mini');
      assert.match(calls[0].messages[1].content, /Halves and quarters practice/);
      assert.match(calls[0].messages[1].content, /Subject: Math/);
    } finally { server.close(); }
  });
  if (previousKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previousKey;
});

test('late work is accepted and flagged; on-time work is not flagged', async () => {
  assert.equal(isLate(null), false);
  assert.equal(isLate('2026-01-01T00:00:00Z', new Date('2026-01-02T00:00:00Z')), true);
  assert.equal(isLate('2026-01-03T00:00:00Z', new Date('2026-01-02T00:00:00Z')), false);
  for (const [dueDate, expectedLate] of [[new Date(Date.now() - 3 * 86_400_000), true], [new Date(Date.now() + 86_400_000), false]]) {
    await withPatches(async set => {
      let saved, message;
      set(Homework, 'findById', async () => ({ _id: ids.homework, classId: ids.class, title: 'Essay', status: 'published', dueDate }));
      set(Class, 'findById', async () => classRow);
      set(User, 'findById', () => ({ select: async () => ({ schoolId: ids.school }) }));
      set(StuAssignToClass, 'exists', async () => ({ _id: 'enrolled' }));
      set(Submission, 'findOne', async () => null);
      set(Submission, 'findOneAndUpdate', async (filter, update) => { saved = update.$set; return { _id: 's1', toObject: () => ({ ...update.$set }) }; });
      set(notifications, 'createNotification', async value => { message = value.message; });
      set(notifications, 'emitStudentDataChanged', async () => {});
      const result = await invoke(saveSubmission, { user: student, params: { id: ids.homework }, body: { response: 'My essay', submit: 'true' } });
      assert.equal(result.error, undefined, 'late work is never blocked');
      assert.equal(saved.status, 'submitted');
      assert.equal(saved.late, expectedLate);
      assert.equal(result.body.data.late, expectedLate);
      assert.equal(/\(late\)/.test(message), expectedLate);
    });
  }
});

test('lessons: date, standard, objective and summary are saved; title plus objective or summary required', async () => {
  await withPatches(async set => {
    let created = null;
    set(User, 'findById', async () => teacher);
    set(User, 'findOne', async () => null);
    set(Class, 'findById', async () => classRow);
    set(StuAssignToClass, 'find', async () => []);
    set(Lesson, 'create', async data => { created = data; return { ...data, _id: ids.lesson }; });
    let result = await invoke(lessons.createLesson, { body: { classId: ids.class, title: 'Fractions', standard: '4.NF.1', summary: 'Equivalent fractions', lessonDate: '2026-12-22' } });
    assert.equal(result.error, undefined);
    assert.equal(created.standard, '4.NF.1');
    assert.equal(created.summary, 'Equivalent fractions');
    assert.equal(created.objective, '');
    assert.equal(created.lessonDate.toISOString().slice(0, 10), '2026-12-22');
    created = null;
    result = await invoke(lessons.createLesson, { body: { classId: ids.class, title: 'Empty' } });
    assert.equal(result.error.statusCode, 400);
    assert.equal(created, null);
    result = await invoke(lessons.createLesson, { body: { classId: ids.class, title: 'Today', objective: 'Compare' } });
    assert.equal(result.error, undefined);
    assert.ok(Date.now() - created.lessonDate.getTime() < 60_000, 'date is filled automatically');
  });
});

test('lesson lists are newest lesson day first, with old lessons falling back to created date', async () => {
  await withPatches(async set => {
    const capture = {};
    set(Class, 'find', () => ({ distinct: async () => [ids.class] }));
    set(Lesson, 'find', findChain([
      { _id: 'old', title: 'Old', created_at: new Date('2026-03-01') },
      { _id: 'new', title: 'New', lessonDate: new Date('2026-12-20'), created_at: new Date('2026-01-01') },
      { _id: 'mid', title: 'Mid', lessonDate: new Date('2026-06-01'), created_at: new Date('2026-06-01') },
    ], capture));
    const result = await invoke(lessons.getArchivedLessons, {});
    assert.deepEqual(result.body.data.map(row => row._id), ['new', 'mid', 'old']);
    assert.equal(result.body.data[2].lessonDate.toISOString(), new Date('2026-03-01').toISOString());
    assert.deepEqual(capture.sort, { lessonDate: -1, created_at: -1 });
  });
});

test('archiving and restoring a lesson never deletes or edits its assignments and homework', async () => {
  await withPatches(async set => {
    let lessonUpdate; const homeworkWrites = [];
    for (const key of ['updateMany', 'deleteMany', 'findByIdAndUpdate', 'findByIdAndDelete', 'updateOne']) {
      set(Homework, key, async () => { homeworkWrites.push(key); });
    }
    set(Lesson, 'findById', async () => ({ _id: ids.lesson, isArchived: false }));
    set(Lesson, 'findByIdAndUpdate', async (id, update) => { lessonUpdate = update; return { _id: id, isArchived: update.$set.isArchived }; });
    let result = await invoke(lessons.updateLessonStatus, { params: { lessonId: ids.lesson }, body: { archived: true } });
    assert.equal(result.error, undefined);
    assert.deepEqual(lessonUpdate, { $set: { isArchived: true } });
    assert.match(result.body.message, /assignments, homework, assessments and resources are kept/);
    result = await invoke(lessons.updateLessonStatus, { params: { lessonId: ids.lesson }, body: { archived: false } });
    assert.deepEqual(lessonUpdate, { $set: { isArchived: false } });
    assert.equal(result.body.message, 'Lesson restored.');
    assert.deepEqual(homeworkWrites, []);
  });
});
