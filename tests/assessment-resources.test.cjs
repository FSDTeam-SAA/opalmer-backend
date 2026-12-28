// Assessment attachments, Learning Tips and Homework Help posts (client Dec-25
// round). Database, Cloudinary and notifications are mocked.
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node/register/transpile-only');
const config = require('../src/config/config').default;
const { User } = require('../src/models/user.model');
const { Class } = require('../src/models/class.model');
const { Quiz } = require('../src/models/quiz.model');
const { QuizQA } = require('../src/models/quizQA.model');
const { StuAssignToClass } = require('../src/models/stuAssignToClass.model');
const { LearningTip } = require('../src/models/learningTip.model');
const { TeacherResource } = require('../src/models/teacherResource.model');
const { Homework } = require('../src/models/homework.model');
const cloud = require('../src/utils/cloudinary');
const notifications = require('../src/sockets/notification.service');
const media = require('../src/services/mediaCleanup.service');
const gradingController = require('../src/controllers/grading.controller').default;
const quizController = require('../src/controllers/quiz.controller');
const tips = require('../src/controllers/learningTip.controller');
const feed = require('../src/controllers/feed.controller');
const { resourceAccess } = require('../src/middlewares/resourceAccess.middleware');
const { attachmentAllowed } = require('../src/middlewares/attachmentUpload.middleware');
const { parseLinks } = require('../src/services/resourceContent.service');

const ids = {
  teacher: '507f1f77bcf86cd799439031', school: '507f1f77bcf86cd799439032', class: '507f1f77bcf86cd799439033',
  quiz: '507f1f77bcf86cd799439034', other: '507f1f77bcf86cd799439035', parent: '507f1f77bcf86cd799439036',
  student: '507f1f77bcf86cd799439037', tip: '507f1f77bcf86cd799439038', admin: '507f1f77bcf86cd799439039',
  otherSchool: '507f1f77bcf86cd799439040', resource: '507f1f77bcf86cd799439041',
};
const teacher = { _id: ids.teacher, type: 'teacher', role: 'user', schoolId: ids.school };
const otherTeacher = { _id: ids.other, type: 'teacher', role: 'user', schoolId: ids.school };
const parent = { _id: ids.parent, type: 'parent', role: 'user', schoolId: ids.school };
const student = { _id: ids.student, type: 'student', role: 'user', schoolId: ids.school };
const administrator = { _id: ids.admin, type: 'administrator', role: 'administrator', schoolId: ids.school };

function patch(object, key, value, restores) {
  const original = object[key]; object[key] = value; restores.push(() => { object[key] = original; });
}
async function invoke(handler, req) {
  let error, body, status = 200;
  const res = { status(value) { status = value; return this; }, json(value) { body = value; return this; }, setHeader() {}, send(value) { body = value; return this; } };
  await handler({ query: {}, params: {}, body: {}, headers: {}, ...req }, res, value => { error = value; });
  return { error, body, status };
}
const runAccess = (module, req) => new Promise(resolve => resourceAccess(module)({ headers: {}, params: {}, query: {}, body: {}, ...req }, {}, resolve));
const file = (name, mimetype, fieldname = 'attachments') => ({ path: `/tmp/does-not-exist-${name}`, originalname: name, mimetype, fieldname });
let uploadCount = 0;
const mockUploads = restores => patch(cloud, 'uploadToCloudinary', async path => {
  uploadCount++;
  const name = path.split('does-not-exist-')[1];
  const kind = /\.(pdf|docx?)$/.test(name) ? 'raw' : 'image';
  return { secure_url: `https://res.cloudinary.com/demo/${kind}/upload/v1/${name}`, public_id: `p-${name}` };
}, restores);

// ---------------------------------------------------------------- Task 1 --

test('assessment attachments: only PDF, JPG/JPEG/PNG/HEIC and DOC/DOCX are accepted', () => {
  for (const [name, mime] of [
    ['a.pdf', 'application/pdf'], ['b.jpg', 'image/jpeg'], ['c.jpeg', 'image/jpeg'], ['d.png', 'image/png'],
    ['e.heic', 'image/heic'], ['f.doc', 'application/msword'],
    ['g.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'], ['h.PDF', 'application/octet-stream'],
  ]) assert.equal(attachmentAllowed(file(name, mime)), true, name);
  for (const [name, mime] of [
    ['x.exe', 'application/octet-stream'], ['y.mp4', 'video/mp4'], ['z.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ['w.pdf', 'text/html'], ['v.svg', 'image/svg+xml'],
  ]) assert.equal(attachmentAllowed(file(name, mime)), false, name);
  // The cover image field takes photos only.
  assert.equal(attachmentAllowed(file('cover.png', 'image/png', 'image')), true);
  assert.equal(attachmentAllowed(file('cover.pdf', 'application/pdf', 'image')), false);
});

function sessionFixtures(restores, session) {
  const calls = { updates: [] };
  patch(Quiz, 'findById', async () => session, restores);
  patch(Quiz, 'findByIdAndUpdate', async (id, update) => { calls.updates.push(update); return { ...session, ...update, toObject() { return { ...session, ...update }; } }; }, restores);
  patch(QuizQA, 'findOne', () => ({ select: async () => ({ questions: [{}, {}] }) }), restores);
  mockUploads(restores);
  return calls;
}

test('assessment attachments are saved with url, public_id, filename and mimeType for the owner teacher only', async () => {
  const restores = [];
  const cloudName = config.cloudinary.cloudName;
  try {
    config.cloudinary.cloudName = 'demo';
    const session = { _id: ids.quiz, teacherId: ids.teacher, classId: ids.class, attachments: [] };
    const calls = sessionFixtures(restores, session);
    const files = [file('worksheet.pdf', 'application/pdf'), file('diagram.png', 'image/png'), file('notes.docx', 'application/octet-stream')];
    let result = await invoke(gradingController.addSessionAttachments, { user: teacher, params: { sessionId: ids.quiz }, files });
    assert.ifError(result.error);
    const saved = calls.updates[0].attachments;
    assert.deepEqual(saved.map(a => a.filename), ['worksheet.pdf', 'diagram.png', 'notes.docx']);
    assert.equal(saved[0].public_id, 'p-worksheet.pdf');
    assert.equal(saved[0].mimeType, 'application/pdf');
    assert.match(saved[0].url, /^https:\/\/res\.cloudinary\.com\/demo\/raw\/upload/);
    // PDFs/Word files also get a signed download link in the response.
    assert.ok(result.body.data.attachments[0].downloadUrl);
    assert.equal(result.body.data.questionCount, 2);

    // Another teacher cannot attach files to this assessment.
    result = await invoke(gradingController.addSessionAttachments, { user: otherTeacher, params: { sessionId: ids.quiz }, files });
    assert.equal(result.error.statusCode, 403);
    assert.equal(calls.updates.length, 1);

    // At most 10 attachments in total, checked before anything is uploaded.
    session.attachments = Array.from({ length: 9 }, (_, i) => ({ url: `https://x/${i}.pdf`, public_id: `old-${i}`, filename: `${i}.pdf`, mimeType: 'application/pdf' }));
    uploadCount = 0;
    result = await invoke(gradingController.addSessionAttachments, { user: teacher, params: { sessionId: ids.quiz }, files });
    assert.equal(result.error.statusCode, 400);
    assert.equal(uploadCount, 0);

    // Removing by public_id keeps the others.
    result = await invoke(gradingController.removeSessionAttachments, { user: teacher, params: { sessionId: ids.quiz }, body: { publicId: 'old-3' } });
    assert.ifError(result.error);
    assert.equal(calls.updates.at(-1).attachments.length, 8);
    assert.ok(!calls.updates.at(-1).attachments.some(a => a.public_id === 'old-3'));
    result = await invoke(gradingController.removeSessionAttachments, { user: otherTeacher, params: { sessionId: ids.quiz }, body: { publicId: 'old-4' } });
    assert.equal(result.error.statusCode, 403);
  } finally { config.cloudinary.cloudName = cloudName; restores.reverse().forEach(r => r()); }
});

test('POST/PUT /quizzes accept attachments on create, add/remove on update, and never take attachments from the body', async () => {
  const restores = [];
  try {
    let created;
    patch(Quiz, 'create', async doc => { created = doc; return { _id: ids.quiz, ...doc }; }, restores);
    patch(StuAssignToClass, 'find', async () => [], restores);
    patch(User, 'findOne', async () => null, restores);
    mockUploads(restores);
    let result = await invoke(quizController.createQuiz, {
      user: teacher,
      body: { teacherId: ids.teacher, classId: ids.class, title: 'Fractions', time: 10 },
      files: { image: [file('cover.png', 'image/png', 'image')], attachments: [file('a.pdf', 'application/pdf'), file('b.heic', 'image/heic')] },
    });
    assert.ifError(result.error);
    assert.equal(created.image, 'https://res.cloudinary.com/demo/image/upload/v1/cover.png');
    assert.deepEqual(created.attachments.map(a => a.filename), ['a.pdf', 'b.heic']);

    const existing = [{ url: 'https://x/1.pdf', public_id: 'keep', filename: '1.pdf', mimeType: 'application/pdf' }, { url: 'https://x/2.pdf', public_id: 'drop', filename: '2.pdf', mimeType: 'application/pdf' }];
    patch(Quiz, 'findById', () => ({ select: () => ({ lean: async () => ({ attachments: existing }) }) }), restores);
    let update;
    patch(Quiz, 'findByIdAndUpdate', async (_id, value) => { update = value; return { _id: ids.quiz, ...value }; }, restores);
    result = await invoke(quizController.updateQuiz, {
      user: teacher, params: { quizId: ids.quiz },
      body: { title: 'Fractions 2', removeAttachments: JSON.stringify(['drop']), attachments: [{ url: 'https://evil.example/x.pdf' }] },
      files: { attachments: [file('c.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')] },
    });
    assert.ifError(result.error);
    assert.deepEqual(update.attachments.map(a => a.public_id), ['keep', 'p-c.docx']);
    assert.equal(update.removeAttachments, undefined);

    // An update that does not touch attachments leaves them alone.
    result = await invoke(quizController.updateQuiz, { user: teacher, params: { quizId: ids.quiz }, body: { title: 'Only title', attachments: [] } });
    assert.ifError(result.error);
    assert.equal('attachments' in update, false);
  } finally { restores.reverse().forEach(r => r()); }
});

test('quiz, learning tip and homework help files are registered for Cloudinary cleanup', () => {
  const cloudName = config.cloudinary.cloudName;
  try {
    config.cloudinary.cloudName = 'demo';
    assert.ok(media.mediaFields.Quiz.includes('attachments'));
    assert.ok(media.mediaFields.LearningTip.includes('files'));
    assert.ok(media.mediaFields.TeacherResource.includes('files'));
    const assets = media.recordAssets({
      image: '',
      attachments: [
        { url: 'https://res.cloudinary.com/demo/raw/upload/v1/folder/sheet.pdf', public_id: 'folder/sheet.pdf' },
        { url: 'https://res.cloudinary.com/demo/image/upload/v1/folder/photo.jpg', public_id: 'folder/photo' },
      ],
    }, media.mediaFields.Quiz);
    assert.deepEqual(assets.map(a => [a.resourceType, a.publicId]), [['raw', 'folder/sheet.pdf'], ['image', 'folder/photo']]);
    // Deleting an assessment runs the cleanup hooks.
    for (const op of ['findOneAndDelete', 'deleteOne']) assert.ok(Quiz.schema.s.hooks._pres.get(op)?.length, op);
  } finally { config.cloudinary.cloudName = cloudName; }
});

// ---------------------------------------------------------------- Task 2 --

test('links: http/https only, YouTube links are marked as videos', () => {
  const links = parseLinks(JSON.stringify([
    { url: 'https://www.youtube.com/watch?v=abc', title: 'Video' }, 'https://youtu.be/xyz', { url: 'https://khanacademy.org/math' },
  ]));
  assert.deepEqual(links.map(l => l.kind), ['youtube', 'youtube', 'link']);
  assert.equal(links[0].title, 'Video');
  assert.throws(() => parseLinks([{ url: 'javascript:alert(1)' }]), /http/);
  assert.throws(() => parseLinks(['ftp://x.org/file']), /http/);
  assert.equal(parseLinks(undefined), undefined);
});

test('learning tips: teachers and administrators may add, parents and students may only read', async () => {
  const restores = [];
  try {
    let req = { user: parent, method: 'POST', route: { path: '/' }, body: { title: 'Read nightly' } };
    assert.equal((await runAccess('learning-tips', req)).statusCode, 403);
    req = { user: student, method: 'POST', route: { path: '/' }, body: { title: 'Read nightly' } };
    assert.equal((await runAccess('learning-tips', req)).statusCode, 403);

    // A teacher posts for their own school (defaulted when not sent).
    req = { user: teacher, method: 'POST', route: { path: '/' }, body: { title: 'Read nightly' } };
    assert.equal(await runAccess('learning-tips', req), undefined);
    assert.equal(req.body.schoolId, ids.school);
    // ...never for another school.
    req = { user: teacher, method: 'POST', route: { path: '/' }, body: { title: 'x', schoolId: ids.otherSchool } };
    assert.equal((await runAccess('learning-tips', req)).statusCode, 403);
    // Administrators too.
    req = { user: administrator, method: 'POST', route: { path: '/' }, body: { title: 'x' } };
    assert.equal(await runAccess('learning-tips', req), undefined);
    // Teachers may read their school's tips.
    req = { user: teacher, method: 'GET', route: { path: '/by-school' }, query: { schoolId: ids.school } };
    assert.equal(await runAccess('learning-tips', req), undefined);

    // Teachers change only their own tips; administrators any tip in their school.
    patch(LearningTip, 'findById', async () => ({ _id: ids.tip, schoolId: ids.school, administratorId: ids.other }), restores);
    req = { user: teacher, method: 'PATCH', route: { path: '/:id' }, params: { id: ids.tip }, body: { title: 'y' } };
    assert.equal((await runAccess('learning-tips', req)).statusCode, 403);
    req = { user: otherTeacher, method: 'DELETE', route: { path: '/:id' }, params: { id: ids.tip } };
    assert.equal(await runAccess('learning-tips', req), undefined);
    req = { user: administrator, method: 'PATCH', route: { path: '/:id' }, params: { id: ids.tip }, body: { title: 'y' } };
    assert.equal(await runAccess('learning-tips', req), undefined);
  } finally { restores.reverse().forEach(r => r()); }
});

test('learning tip create saves date, title, text, links/videos and files; the author comes from the session', async () => {
  const restores = [];
  try {
    let created;
    patch(LearningTip, 'create', async doc => { created = doc; return { toObject: () => ({ _id: ids.tip, ...doc }) }; }, restores);
    mockUploads(restores);
    const result = await invoke(tips.createLearningTip, {
      user: teacher,
      body: {
        title: '  Reading at home ', description: 'Read 20 minutes every night.', schoolId: ids.school,
        administratorId: ids.other, // ignored
        links: JSON.stringify([{ url: 'https://www.youtube.com/watch?v=abc', title: 'How to read together' }, { url: 'https://example.org/list', title: 'Book list' }]),
      },
      files: { files: [file('guide.pdf', 'application/pdf'), file('chart.jpg', 'image/jpeg'), file('plan.doc', 'application/msword')] },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 201);
    assert.equal(created.title, 'Reading at home');
    assert.equal(created.description, 'Read 20 minutes every night.');
    assert.equal(String(created.administratorId), ids.teacher);
    assert.equal(created.authorType, 'teacher');
    assert.ok(created.tipDate instanceof Date);
    assert.ok(Math.abs(created.tipDate.getTime() - Date.now()) < 5000, 'date defaults to today');
    assert.deepEqual(created.links.map(l => l.kind), ['youtube', 'link']);
    assert.deepEqual(created.files.map(f => f.filename), ['guide.pdf', 'chart.jpg', 'plan.doc']);

    const missing = await invoke(tips.createLearningTip, { user: teacher, body: { title: '   ' } });
    assert.equal(missing.error.statusCode, 400);
  } finally { restores.reverse().forEach(r => r()); }
});

test('learning tip schema keeps legacy image fields and validates new fields', () => {
  const tip = new LearningTip({ administratorId: ids.teacher, schoolId: ids.school, title: 'Old style', imageUrl: 'https://x/y.png', img: ['https://x/z.png'] });
  assert.equal(tip.validateSync(), undefined);
  assert.ok(tip.tipDate instanceof Date);
  const tooMany = new LearningTip({ administratorId: ids.teacher, schoolId: ids.school, title: 'x', files: Array.from({ length: 11 }, (_, i) => ({ url: `https://x/${i}.pdf` })) });
  assert.ok(tooMany.validateSync().errors.files);
});

function helpFixtures(restores, { classTeacher = ids.teacher } = {}) {
  const calls = { created: null, notified: [] };
  patch(Class, 'findById', async () => ({ _id: ids.class, teacherId: classTeacher }), restores);
  patch(User, 'findById', () => ({ select: async () => ({ schoolId: ids.school }) }), restores);
  patch(TeacherResource, 'create', async doc => { calls.created = doc; return { _id: ids.resource, createdAt: new Date(), ...doc }; }, restores);
  patch(notifications, 'notifyClass', async event => { calls.notified.push(event); }, restores);
  mockUploads(restores);
  return calls;
}

test('homework help: teachers post to their own class with text, links and files; parents and students cannot post', async () => {
  const restores = [];
  try {
    const calls = helpFixtures(restores);
    const body = {
      classId: ids.class, title: 'Long division help', description: 'Watch the video, then try the sheet.',
      links: JSON.stringify([{ url: 'https://youtu.be/abc', title: 'Video' }]),
    };
    for (const user of [parent, student]) {
      const denied = await invoke(feed.createHomeworkHelpPost, { user, body });
      assert.equal(denied.error.statusCode, 403);
    }
    let result = await invoke(feed.createHomeworkHelpPost, { user: teacher, body, files: { files: [file('sheet.pdf', 'application/pdf'), file('step.png', 'image/png')] } });
    assert.ifError(result.error);
    assert.equal(result.status, 201);
    assert.equal(calls.created.section, 'homework_help');
    assert.equal(String(calls.created.teacherId), ids.teacher);
    assert.equal(calls.created.description, 'Watch the video, then try the sheet.');
    assert.ok(calls.created.resourceDate instanceof Date);
    assert.deepEqual(calls.created.links.map(l => l.kind), ['youtube']);
    assert.deepEqual(calls.created.files.map(f => f.filename), ['sheet.pdf', 'step.png']);
    assert.equal(calls.notified[0].type, 'homework_help');
    assert.equal(result.body.data.date instanceof Date || typeof result.body.data.date === 'string', true);

    // A teacher of another class cannot post there; teachers must choose a class.
    restores.reverse().forEach(r => r()); restores.length = 0;
    helpFixtures(restores, { classTeacher: ids.other });
    result = await invoke(feed.createHomeworkHelpPost, { user: teacher, body });
    assert.equal(result.error.statusCode, 403);
    result = await invoke(feed.createHomeworkHelpPost, { user: teacher, body: { ...body, classId: undefined } });
    assert.equal(result.error.statusCode, 400);
    // Something to show is required.
    result = await invoke(feed.createHomeworkHelpPost, { user: otherTeacher, body: { classId: ids.class, title: 'Empty' } });
    assert.equal(result.error.statusCode, 400);
  } finally { restores.reverse().forEach(r => r()); }
});

test('homework help: administrators may post school-wide; only the author or school staff may delete', async () => {
  const restores = [];
  try {
    const calls = helpFixtures(restores);
    let result = await invoke(feed.createHomeworkHelpPost, { user: administrator, body: { title: 'Math night', description: 'Join us Thursday.' } });
    assert.ifError(result.error);
    assert.equal(calls.created.schoolId, ids.school);
    assert.equal(calls.created.classId, undefined);
    assert.equal(calls.notified.length, 0);
    assert.equal(result.body.data.schoolWide, true);

    let deleted = 0;
    patch(TeacherResource, 'findById', async () => ({ _id: ids.resource, teacherId: ids.teacher, classId: ids.class }), restores);
    patch(TeacherResource, 'findByIdAndDelete', async () => { deleted++; return {}; }, restores);
    result = await invoke(feed.deleteHomeworkHelpPost, { user: otherTeacher, params: { id: ids.resource } });
    assert.equal(result.error.statusCode, 403);
    result = await invoke(feed.deleteHomeworkHelpPost, { user: parent, params: { id: ids.resource } });
    assert.equal(result.error.statusCode, 403);
    result = await invoke(feed.deleteHomeworkHelpPost, { user: teacher, params: { id: ids.resource } });
    assert.ifError(result.error);
    result = await invoke(feed.deleteHomeworkHelpPost, { user: administrator, params: { id: ids.resource } });
    assert.ifError(result.error);
    assert.equal(deleted, 2);
  } finally { restores.reverse().forEach(r => r()); }
});

test('parent homework help feed shows new posts (no assignment needed) with date, text, links and files, and old single-file rows', async () => {
  const restores = [];
  const cloudName = config.cloudinary.cloudName;
  try {
    config.cloudinary.cloudName = 'demo';
    let query;
    patch(StuAssignToClass, 'find', () => ({ distinct: async () => [ids.class] }), restores);
    const rows = [
      {
        _id: 'new', title: 'Fractions help', section: 'homework_help', description: 'Steps', resourceDate: new Date('2026-12-01'), createdAt: new Date(),
        classId: { _id: ids.class, subject: 'Math', grade: 5 },
        links: [{ url: 'https://youtu.be/abc', title: 'Video', kind: 'youtube' }],
        files: [{ url: 'https://res.cloudinary.com/demo/raw/upload/v1/sheet.pdf', public_id: 'sheet.pdf', filename: 'sheet.pdf', mimeType: 'application/pdf' }],
      },
      { _id: 'old', title: 'Legacy', homeworkId: 'hw1', link: 'https://example.org/help', createdAt: new Date('2026-01-01'), classId: { _id: ids.class, subject: 'Math', grade: 5 } },
      { _id: 'plain', title: 'Plain resource', link: 'https://example.org/r', createdAt: new Date(), classId: { _id: ids.class } },
    ];
    patch(TeacherResource, 'find', q => { query = q; return { sort: () => ({ limit: () => ({ populate: () => ({ lean: async () => rows }) }) }) }; }, restores);
    patch(Homework, 'find', () => ({ select: () => ({ lean: async () => [{ _id: 'hw1', title: 'Worksheet 3', status: 'published', studentIds: [] }] }) }), restores);
    const result = await invoke(feed.feedHomeworkHelp, { user: student });
    assert.ifError(result.error);
    const data = result.body.data;
    assert.deepEqual(data.map(r => r._id), ['new', 'old']);
    assert.equal(data[0].description, 'Steps');
    assert.equal(new Date(data[0].date).toISOString().slice(0, 10), '2026-12-01');
    assert.equal(data[0].links[0].kind, 'youtube');
    assert.ok(data[0].files[0].downloadUrl, 'PDF gets a signed download link');
    assert.equal(data[0].homework, null);
    assert.equal(data[1].url, 'https://example.org/help');
    assert.equal(data[1].homework.title, 'Worksheet 3');
    assert.equal(data[1].section, 'homework_help');
    // School-wide posts for the student's school are included.
    assert.ok(JSON.stringify(query).includes(ids.school));
  } finally { config.cloudinary.cloudName = cloudName; restores.reverse().forEach(r => r()); }
});
