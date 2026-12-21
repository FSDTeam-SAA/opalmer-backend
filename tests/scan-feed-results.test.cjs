const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('ts-node/register/transpile-only');
const { User } = require('../src/models/user.model');
const { Class } = require('../src/models/class.model');
const { Quiz } = require('../src/models/quiz.model');
const { QuizQA } = require('../src/models/quizQA.model');
const { QuizResult } = require('../src/models/quizResult.model');
const { StuAssignToClass } = require('../src/models/stuAssignToClass.model');
const { ParentsChild } = require('../src/models/parentsChild.model');
const { Announcement } = require('../src/models/announcement.model');
const { Audit } = require('../src/models/audit.model');
const { Notification } = require('../src/models/notification.model');
const cloud = require('../src/utils/cloudinary');
const notifications = require('../src/sockets/notification.service');
const scan = require('../src/services/scanGrading.service');
const { scanGrade, SCAN_CONFLICT_MESSAGE } = require('../src/controllers/gradeReview.controller');
const feed = require('../src/controllers/feed.controller');
const { saveAssessment, parseResultsMode } = require('../src/services/assessment.service');
const { csvCell, toCsv } = require('../src/utils/csv');
const { reportToCsv } = require('../src/controllers/reports.controller');

const ids = {
  teacher: '507f1f77bcf86cd799439021', school: '507f1f77bcf86cd799439022', class: '507f1f77bcf86cd799439023',
  student: '507f1f77bcf86cd799439024', quiz: '507f1f77bcf86cd799439025', parent: '507f1f77bcf86cd799439026',
  other: '507f1f77bcf86cd799439027', result: '507f1f77bcf86cd799439028',
};
const teacher = { _id: ids.teacher, type: 'teacher', role: 'user', schoolId: ids.school };
const questions = [
  { question: 'Q1', options: ['3', '4', '5'], answer: '4' },
  { question: 'Q2', options: ['red', 'blue'], answer: 'blue' },
  { question: 'Q3', options: ['yes', 'no'], answer: 'yes' },
];

function patch(object, key, value, restores) {
  const original = object[key]; object[key] = value; restores.push(() => { object[key] = original; });
}
async function invoke(handler, req) {
  let error, body, status = 200;
  const res = { status(value) { status = value; return this; }, json(value) { body = value; return this; }, setHeader() {}, send(value) { body = value; return this; } };
  await handler({ query: {}, params: {}, body: {}, ...req }, res, value => { error = value; });
  return { error, body, status };
}
function tempImage() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-test-'));
  const file = path.join(dir, 'sheet.jpg');
  fs.writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  return { path: file, originalname: 'sheet.jpg', mimetype: 'image/jpeg' };
}
function scanFixtures(restores, { existing = null, enrolled = true } = {}) {
  const calls = { updates: [], audits: [], uploads: 0 };
  patch(Quiz, 'findById', async () => ({ _id: ids.quiz, classId: ids.class, teacherId: ids.teacher, title: 'Fractions quiz' }), restores);
  patch(Class, 'findById', async () => ({ _id: ids.class, teacherId: ids.teacher }), restores);
  patch(User, 'findById', () => ({ select: async () => ({ schoolId: ids.school }) }), restores);
  patch(StuAssignToClass, 'exists', async () => (enrolled ? { _id: 'x' } : null), restores);
  patch(QuizQA, 'findOne', async () => ({ questions }), restores);
  patch(QuizResult, 'findOne', async () => existing, restores);
  patch(QuizResult, 'findOneAndUpdate', (filter, update) => {
    calls.updates.push({ filter, update });
    return { populate: async () => ({ _id: ids.result, quizId: ids.quiz, studentId: { _id: ids.student, username: 'Test Student', Id: 'TEST-1001' }, ...update.$set }) };
  }, restores);
  patch(cloud, 'uploadToCloudinary', async () => { calls.uploads++; return { secure_url: 'https://res.cloudinary.com/demo/image/upload/v1/sheet.jpg', public_id: 'sheet' }; }, restores);
  patch(cloud, 'deleteFromCloudinary', async () => ({ result: 'ok' }), restores);
  patch(Audit, 'create', async doc => { calls.audits.push(doc); return doc; }, restores);
  return calls;
}

test('scan-to-grade reads letters/text from the (mocked) vision model, scores against the key and stores a scan result', async () => {
  const restores = [];
  try {
    const calls = scanFixtures(restores);
    let seen;
    scan.setScanReader(async input => { seen = input; return { readable: true, answers: [{ index: 1, answer: 'B' }, { index: 2, answer: 'red' }, { index: 3, answer: '' }] }; });
    const file = tempImage();
    const result = await invoke(scanGrade, { user: teacher, body: { quizId: ids.quiz, studentId: ids.student }, file });
    assert.ifError(result.error);
    assert.match(seen.imageUrl, /^data:image\/jpeg;base64,/);
    assert.deepEqual(seen.questions.map(q => q.index), [1, 2, 3]);
    const saved = result.body.data.result;
    assert.equal(saved._id, ids.result);
    assert.equal(saved.score, 1);
    assert.equal(saved.source, 'scan');
    assert.equal(saved.gradeStatus, 'pending_review');
    assert.equal(saved.progress.status, 'completed');
    assert.equal(saved.progress.totalQuestions, 3);
    assert.equal(saved.scanImage, 'https://res.cloudinary.com/demo/image/upload/v1/sheet.jpg');
    assert.deepEqual(saved.answers.map(a => [a.selectedAnswer, a.isCorrect]), [['4', true], ['red', false], ['', false]]);
    assert.equal(saved.studentId.Id, 'TEST-1001');
    assert.deepEqual(calls.updates[0].filter['progress.status'], { $ne: 'completed' });
    assert.equal(calls.audits[0].action, 'grade.scan');
    assert.equal(fs.existsSync(file.path), false, 'temp upload is removed');
  } finally { scan.setScanReader(); restores.reverse().forEach(restore => restore()); }
});

test('scan-to-grade returns 409 for an existing submission unless replace=true, 422 for unreadable photos and 403 for unenrolled students', async () => {
  const restores = [];
  try {
    let calls = scanFixtures(restores, { existing: { _id: ids.result, score: 2, progress: { status: 'completed' } } });
    let reads = 0;
    scan.setScanReader(async () => { reads++; return { readable: true, answers: [{ index: 1, answer: 'A' }] }; });
    let result = await invoke(scanGrade, { user: teacher, body: { quizId: ids.quiz, studentId: ids.student }, file: tempImage() });
    assert.equal(result.error.statusCode, 409);
    assert.equal(result.error.message, SCAN_CONFLICT_MESSAGE);
    assert.equal(reads, 0); assert.equal(calls.uploads, 0);
    result = await invoke(scanGrade, { user: teacher, body: { quizId: ids.quiz, studentId: ids.student, replace: 'true' }, file: tempImage() });
    assert.ifError(result.error);
    assert.equal(calls.updates[0].filter['progress.status'], undefined);
    assert.equal(calls.audits[0].detail.replaced, true);

    scan.setScanReader(async () => ({ readable: false, answers: [] }));
    result = await invoke(scanGrade, { user: teacher, body: { quizId: ids.quiz, studentId: ids.student, replace: 'true' }, file: tempImage() });
    assert.equal(result.error.statusCode, 422);
    assert.match(result.error.message, /Retake the photo/);

    restores.reverse().forEach(restore => restore()); restores.length = 0;
    calls = scanFixtures(restores, { enrolled: false });
    result = await invoke(scanGrade, { user: teacher, body: { quizId: ids.quiz, studentId: ids.student }, file: tempImage() });
    assert.equal(result.error.statusCode, 403);
    assert.equal(calls.uploads, 0);

    // Another teacher's class
    restores.reverse().forEach(restore => restore()); restores.length = 0;
    scanFixtures(restores);
    result = await invoke(scanGrade, { user: { ...teacher, _id: ids.other }, body: { quizId: ids.quiz, studentId: ids.student }, file: tempImage() });
    assert.equal(result.error.statusCode, 403);
  } finally { scan.setScanReader(); restores.reverse().forEach(restore => restore()); }
});

test('scan replies map letters and option text onto real options and tolerate junk', () => {
  assert.equal(scan.resolveOption('b', ['x', 'y']), 'y');
  assert.equal(scan.resolveOption('(A)', ['x', 'y']), 'x');
  assert.equal(scan.resolveOption('Y', ['x', 'y']), 'y');
  assert.equal(scan.resolveOption('D', ['x', 'y']), '');
  assert.equal(scan.resolveOption('maybe', ['x', 'y']), '');
  assert.deepEqual(scan.parseScanReply('not json'), { readable: false, answers: [] });
  assert.deepEqual(scan.parseScanReply('```json\n{"readable":true,"answers":[{"index":1,"answer":"A"}]}\n```'), { readable: true, answers: [{ index: 1, answer: 'A' }] });
  delete process.env.OPENAI_VISION_MODEL; assert.equal(scan.visionModel(), 'gpt-4o');
});

test('feeds: a student reads only their own feed', async () => {
  const restores = [];
  try {
    patch(StuAssignToClass, 'find', () => ({ distinct: async () => [ids.class] }), restores);
    let query;
    patch(Announcement, 'find', q => { query = q; return { sort: () => ({ limit: () => ({ populate: () => ({ populate: () => ({ lean: async () => [{ _id: 'a1', title: 'Trip', message: 'Bring lunch', createdAt: new Date(), classId: { _id: ids.class, subject: 'Math', grade: 6 }, teacherId: { _id: ids.teacher, username: 'Ms T' } }] }) }) }) }) }; }, restores);
    const student = { _id: ids.student, type: 'student', role: 'user', schoolId: ids.school };
    let result = await invoke(feed.feedAnnouncements, { user: student });
    assert.ifError(result.error);
    assert.equal(result.body.data[0].title, 'Trip');
    assert.equal(result.body.data[0].classId.name, 'Math · Grade 6');
    assert.deepEqual(query.notifyStudent, { $ne: false });
    result = await invoke(feed.feedAnnouncements, { user: student, query: { studentId: ids.student } });
    assert.ifError(result.error);
    for (const handler of [feed.feedAnnouncements, feed.feedResources, feed.feedHomeworkHelp]) {
      result = await invoke(handler, { user: student, query: { studentId: ids.other } });
      assert.equal(result.error.statusCode, 403);
    }
  } finally { restores.reverse().forEach(restore => restore()); }
});

test('feeds: a parent reads only a linked child and must say which child', async () => {
  const restores = [];
  try {
    const parent = { _id: ids.parent, type: 'parent', role: 'user', schoolId: ids.school };
    patch(ParentsChild, 'exists', async q => (String(q.childId) === ids.student ? { _id: 'link' } : null), restores);
    patch(User, 'findById', async id => (String(id) === ids.student ? { _id: ids.student, type: 'student', schoolId: ids.school } : String(id) === ids.parent ? { _id: ids.parent, type: 'parent' } : null), restores);
    patch(StuAssignToClass, 'find', () => ({ distinct: async () => [] }), restores);
    let result = await invoke(feed.feedResources, { user: parent, query: { studentId: ids.student } });
    assert.ifError(result.error);
    assert.deepEqual(result.body.data, []);
    result = await invoke(feed.feedResources, { user: parent, query: { studentId: ids.other } });
    assert.equal(result.error.statusCode, 403);
    result = await invoke(feed.feedHomeworkHelp, { user: parent, query: { studentId: 'not-an-id' } });
    assert.equal(result.error.statusCode, 403);
    result = await invoke(feed.feedAnnouncements, { user: parent, query: { studentId: ids.parent } });
    assert.equal(result.error.statusCode, 403, 'a parent cannot read a feed for a non-student');
    result = await invoke(feed.feedAnnouncements, { user: parent, query: {} });
    assert.equal(result.error.statusCode, 400);
  } finally { restores.reverse().forEach(restore => restore()); }
});

test('resource type comes from file extension, Cloudinary path or video link', () => {
  const t = feed.resourceType;
  assert.equal(t({ file: { url: 'https://res.cloudinary.com/x/raw/upload/v1/a.pdf', filename: 'Worksheet.pdf' } }), 'pdf');
  assert.equal(t({ file: { url: 'https://res.cloudinary.com/x/video/upload/v1/a.mp4', filename: 'lesson.mp4' } }), 'video');
  assert.equal(t({ file: { url: 'https://res.cloudinary.com/x/image/upload/v1/a.png', filename: 'chart.PNG' } }), 'image');
  assert.equal(t({ file: { url: 'https://res.cloudinary.com/x/raw/upload/v1/a.docx', filename: 'notes.docx' } }), 'file');
  assert.equal(t({ link: 'https://www.youtube.com/watch?v=abc' }), 'video');
  assert.equal(t({ link: 'https://youtu.be/abc' }), 'video');
  assert.equal(t({ link: 'https://vimeo.com/123' }), 'video');
  assert.equal(t({ link: 'https://cdn.example.com/clip.mp4?x=1' }), 'video');
  assert.equal(t({ link: 'https://example.com/help' }), 'link');
});

function assessmentFixtures(restores, resultsMode) {
  const calls = { update: null, notified: [] };
  const student = { _id: ids.student, type: 'student', role: 'user', schoolId: ids.school };
  patch(Quiz, 'findById', async () => ({ _id: ids.quiz, classId: ids.class, teacherId: ids.teacher, title: 'Quiz', status: 'published', time: 10, resultsMode }), restores);
  patch(Class, 'findById', async () => ({ _id: ids.class, teacherId: ids.teacher }), restores);
  patch(User, 'findById', () => ({ select: async () => ({ schoolId: ids.school }) }), restores);
  patch(StuAssignToClass, 'exists', async () => ({ _id: 'x' }), restores);
  patch(QuizQA, 'findOne', async () => ({ questions }), restores);
  const progress = { answeredCount: 0, totalQuestions: 3, remainingTime: 600, status: 'ongoing' };
  patch(QuizResult, 'findOne', () => ({ select: async () => ({
    _id: ids.result, quizId: ids.quiz, studentId: ids.student, deadline: new Date(Date.now() + 600000), updatedAt: new Date(),
    questionSnapshot: questions, answers: questions.map(q => ({ question: q.question, selectedAnswer: '' })), progress,
    toObject: () => ({ progress }),
  }) }), restores);
  patch(QuizResult, 'findOneAndUpdate', async (_filter, update) => {
    calls.update = update.$set;
    return { _id: ids.result, quizId: ids.quiz, studentId: ids.student, gradeStatus: 'pending_review', ...update.$set };
  }, restores);
  patch(notifications, 'emitUserDataChanged', () => {}, restores);
  patch(notifications, 'notifyStudentFamily', async event => { calls.notified.push(event); }, restores);
  return { calls, student };
}

test('immediate quizzes release the auto-graded score on submit; teacher_review quizzes keep it hidden', async () => {
  const restores = [];
  const answers = [{ question: 'Q1', selectedAnswer: '4' }, { question: 'Q2', selectedAnswer: 'blue' }, { question: 'Q3', selectedAnswer: 'no' }];
  try {
    let { calls, student } = assessmentFixtures(restores, 'immediate');
    let data = await saveAssessment(student, ids.quiz, answers, true);
    assert.equal(calls.update.gradeStatus, 'released');
    assert.equal(calls.update.autoGraded, true);
    assert.ok(calls.update.releasedAt instanceof Date);
    assert.equal(data.score, 2);
    assert.equal(data.percentage, 66.67);
    assert.equal(data.progress.totalQuestions, 3);
    assert.equal(data.gradeStatus, 'released');
    assert.equal(data.autoGraded, true);
    assert.equal(data.answers[2].isCorrect, false);
    assert.equal(calls.notified[0].type, 'grade');
    restores.reverse().forEach(restore => restore()); restores.length = 0;

    ({ calls, student } = assessmentFixtures(restores, 'teacher_review'));
    data = await saveAssessment(student, ids.quiz, answers, true);
    assert.equal(calls.update.gradeStatus, undefined);
    assert.equal(data.score, undefined);
    assert.equal(data.gradeStatus, 'pending_review');
    assert.equal(data.autoGraded, false);
    assert.equal(calls.notified.length, 0);
  } finally { restores.reverse().forEach(restore => restore()); }
});

test('resultsMode accepts only the documented values', () => {
  assert.equal(parseResultsMode(undefined), undefined);
  assert.equal(parseResultsMode(''), undefined);
  assert.equal(parseResultsMode('immediate'), 'immediate');
  assert.equal(parseResultsMode('teacher_review'), 'teacher_review');
  assert.throws(() => parseResultsMode('instant'), error => error.statusCode === 400);
  assert.throws(() => parseResultsMode({ $ne: 1 }), error => error.statusCode === 400);
  assert.equal(new Quiz({ teacherId: ids.teacher, classId: ids.class, title: 'x' }).resultsMode, 'teacher_review');
});

test('CSV cells escape commas, quotes and newlines and neutralise formulas', () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('Smith, Jo'), '"Smith, Jo"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('line1\nline2'), '"line1\nline2"');
  assert.equal(csvCell('=HYPERLINK("http://x")'), '"\'=HYPERLINK(""http://x"")"');
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell('-2'), "'-2");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(87), '87');
  assert.equal(toCsv(['a', 'b'], [[1, 'x,y']]), 'a,b\r\n1,"x,y"\r\n');
  const csv = reportToCsv({
    columns: [{ key: 'studentId', label: 'Student ID' }, { key: 'name', label: 'Name' }, { key: 'q1', label: 'Quiz, 1 (%)' }, { key: 'average', label: 'Average (%)' }],
    rows: [{ studentId: 'TEST-1001', name: '=cmd|calc', q1: 90, average: null }],
  });
  assert.equal(csv, 'Student ID,Name,"Quiz, 1 (%)",Average (%)\r\nTEST-1001,\'=cmd|calc,90,\r\n');
});

test('notifications expose referenceId and a normalized category for deep links', () => {
  const json = new Notification({ to: ids.parent, message: 'm', type: 'assignment_grade', id: ids.quiz, studentId: ids.student }).toJSON();
  assert.equal(String(json.referenceId), ids.quiz);
  assert.equal(json.category, 'grade');
  assert.equal(String(json.homeworkId), ids.quiz);
  assert.equal(new Notification({ to: ids.parent, message: 'm', type: 'homework_help', id: ids.quiz }).toJSON().category, 'resource');
  assert.equal(new Notification({ to: ids.parent, message: 'm', type: 'attendance', id: ids.quiz }).toJSON().category, 'attendance');
  assert.equal(new Notification({ to: ids.parent, message: 'm', type: 'lesson', id: ids.quiz }).toJSON().category, 'other');
});
