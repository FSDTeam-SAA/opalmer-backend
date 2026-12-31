// Runs the real app against a throwaway MongoDB. It never touches the database
// in .env: without TEST_MONGO_URI pointing at this computer it does nothing.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27099/opalmer_test npm run test:integration
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const uri = process.env.TEST_MONGO_URI ?? '';
const enabled = /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/\w*test\w*$/.test(uri);
if (!enabled) {
  test('integration tests (set TEST_MONGO_URI to a local *test* database)', { skip: true }, () => {});
} else {
  Object.assign(process.env, {
    MONGO_URI: uri, JWT_SECRET: 'integration-secret', BCRYPT_SALT_ROUNDS: '4', OPENAI_API_KEY: '', GOOGLE_TRANSLATE_API_KEY: 'google-test-key',
    CLOUDINARY_CLOUD_NAME: 'test-cloud', CLOUDINARY_API_KEY: 'x', CLOUDINARY_API_SECRET: 'x', EMAIL_ADDRESS: 'app@example.test', EMAIL_PASSWORD: 'x', SMTP_HOST: '127.0.0.1',
  });
  require('ts-node/register/transpile-only');
  const mongoose = require('mongoose');
  const jwt = require('jsonwebtoken');
  const nodemailer = require('nodemailer');
  const mails = [];
  let mailFails = false;
  nodemailer.createTransport = () => ({
    sendMail: async (mail) => { if (mailFails) throw Object.assign(new Error('auth'), { code: 'EAUTH' }); mails.push(mail); return {}; },
    verify: async () => { if (mailFails) throw new Error('auth'); return true; },
  });
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    if (!String(url).startsWith('https://translation.googleapis.com')) return realFetch(url, init);
    if (String(url).endsWith('/languages')) return Response.json({ data: { languages: [] } });
    const { q, target } = JSON.parse(init.body);
    return Response.json({ data: { translations: q.map((text) => ({ translatedText: `[${target}] ${text}`, detectedSourceLanguage: 'en' })) } });
  };
  const model = (name) => mongoose.model(name);
  const app = require('../../src/app').default;
  let server, base;
  const S = {};
  const token = (user) => jwt.sign({ userId: user._id, purpose: 'access', tokenVersion: user.tokenVersion ?? 0 }, 'integration-secret');
  const call = async (user, method, path, body) => {
    const response = await realFetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: `Bearer ${token(user)}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: response.status, body: json };
  };
  const ok = async (...args) => { const r = await call(...args); assert.ok(r.status < 300, `${args[1]} ${args[2]} -> ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  const user = (Id, type, schoolId, extra = {}) => model('User').create({ Id, username: `Name ${Id}`, password: 'password1', type, role: 'user', schoolId, state: 'active', ...extra });
  const counts = async () => Object.fromEntries(await Promise.all(['User', 'Class', 'Homework', 'Submission', 'Quiz', 'QuizQA', 'QuizResult', 'Room', 'Message', 'CallLog', 'Announcement', 'Attendance', 'Behavior', 'Notification', 'StuAssignToClass', 'ParentsChild', 'School', 'LearningTip', 'LibraryResource']
    .map(async (name) => [name, await model(name).countDocuments()])));

  const seed = async () => {
    await mongoose.connection.dropDatabase();
    const { School } = { School: model('School') };
    const [a, b] = [await School.create({ name: 'School A', code: 'A' }), await School.create({ name: 'School B', code: 'B' })];
    S.a = a; S.b = b;
    S.admin = await user('admin', undefined, undefined, { role: 'admin', email: 'boss@example.test' });
    S.adminA = await user('adminA', undefined, a._id, { role: 'administrator' });
    for (const [key, school] of [['A', a], ['B', b]]) {
      const teacher = S[`t${key}`] = await user(`t${key}`, 'teacher', school._id, { email: `T${key}@Example.test` });
      const student = S[`s${key}`] = await user(`s${key}`, 'student', school._id, { gradeLevel: 4 });
      const parent = S[`p${key}`] = await user(`p${key}`, 'parent', school._id, { language: 'es' });
      await model('ParentsChild').create({ parentId: parent._id, childId: student._id });
      const cls = S[`c${key}`] = await model('Class').create({ teacherId: teacher._id, grade: 4, subject: 'Math', section: key });
      await model('StuAssignToClass').create({ studentId: student._id, classId: cls._id });
      const hw = S[`h${key}`] = await model('Homework').create({ classId: cls._id, userId: teacher._id, title: 'Adding fractions', pointsPossible: 10 });
      await model('Submission').create({ homeworkId: hw._id, classId: cls._id, studentId: student._id, status: 'released', score: 4, releasedAt: new Date() });
      const quiz = await model('Quiz').create({ classId: cls._id, teacherId: teacher._id, title: 'Decimals quiz' });
      await model('QuizQA').create({ quizId: quiz._id, questions: [{ question: 'q', options: ['1', '2'], answer: '1' }] });
      await model('QuizResult').create({ quizId: quiz._id, studentId: student._id, gradeStatus: 'released', percentage: 40 });
      const room = S[`r${key}`] = await model('Room').create({ type: 'direct', participants: [{ userId: teacher._id }, { userId: parent._id }] });
      S[`m${key}`] = await model('Message').create({ roomId: room._id, userId: teacher._id, message: 'Hello parent' });
      await model('CallLog').create({ roomId: room._id, callerId: teacher._id });
      S[`n${key}`] = await model('Announcement').create({ teacherId: teacher._id, classId: cls._id, title: 'Trip', message: 'Bring lunch' });
      await model('Attendance').create({ classId: cls._id, userId: student._id });
      await model('Behavior').create({ classId: cls._id, studentId: student._id, teacherId: teacher._id, message: 'Kind', state: 'positive' });
      await model('LearningTip').create({ administratorId: S.adminA._id, title: 'Tip', schoolId: school._id });
    }
  };
  before(async () => {
    await mongoose.connect(uri);
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}/api/v1`;
  });
  after(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); server.close(); });

  test('class management: admin sees all, administrator only their school, others nothing', async () => {
    await seed();
    const all = await ok(S.admin, 'GET', '/class-admin');
    assert.equal(all.meta.total, 2); assert.equal(all.data[0].studentCount, 1); assert.ok(all.data[0].teacher.name);
    assert.equal((await ok(S.adminA, 'GET', '/class-admin')).meta.total, 1);
    assert.equal((await ok(S.adminA, 'GET', `/class-admin?schoolId=${S.b._id}`)).data[0].section, 'A');
    assert.equal((await ok(S.admin, 'GET', '/class-admin?q=Name%20tB')).data[0].section, 'B');
    assert.equal((await ok(S.admin, 'GET', '/class-admin?grade=5')).meta.total, 0);
    for (const who of [S.tA, S.sA, S.pA]) assert.equal((await call(who, 'GET', '/class-admin')).status, 403);
    const detail = (await ok(S.admin, 'GET', `/class-admin/${S.cA._id}`)).data;
    assert.equal(detail.students[0].Id, 'sA'); assert.equal(detail.students[0].parents[0].Id, 'pA');
    assert.deepEqual(detail.counts, { assignments: 1, assessments: 1, lessons: 0 });
    assert.notEqual((await call(S.adminA, 'GET', `/class-admin/${S.cB._id}`)).status, 200);
    assert.notEqual((await call(S.adminA, 'POST', '/class-admin/delete', { ids: [String(S.cA._id), String(S.cB._id)], confirm: 'DELETE' })).status, 200);
    assert.equal((await counts()).Class, 2);
    await ok(S.admin, 'PATCH', `/class-admin/${S.cA._id}`, { section: 'Blue', grade: 5 });
    assert.equal((await call(S.admin, 'PATCH', `/class-admin/${S.cA._id}`, { teacherId: String(S.tB._id) })).status, 400);
    const second = await user('tA2', 'teacher', S.a._id);
    const joining = await user('sA2', 'student', S.a._id, { gradeLevel: 5 });
    await user('sA3', 'student', S.a._id, { gradeLevel: 4 });
    const options = (await ok(S.adminA, 'GET', `/class-admin/${S.cA._id}/options`)).data;
    assert.deepEqual([options.teachers.map((row) => row.Id), options.students.map((row) => row.Id)], [['tA', 'tA2'], ['sA2']]);
    for (const who of [S.admin, S.adminA]) {
      const enrollment = (await ok(who, 'POST', '/student-assign-to-class', { classId: String(S.cA._id), studentId: String(joining._id) })).data;
      await ok(who, 'DELETE', `/student-assign-to-class/${enrollment._id}`);
    }
    await ok(S.adminA, 'PATCH', `/class-admin/${S.cA._id}`, { teacherId: String(second._id) });
    assert.equal(String((await model('Quiz').findOne({ classId: S.cA._id })).teacherId), String(second._id));
  });

  test('deleting a class removes its work and leaves people and the other class', async () => {
    await seed();
    const ids = [String(S.cA._id)];
    const preview = await ok(S.admin, 'POST', '/class-admin/delete-preview', { ids });
    assert.ok(preview.data.some((row) => row.key === 'homework' && row.count === 1));
    assert.equal((await call(S.admin, 'POST', '/class-admin/delete', { ids })).status, 400);
    await ok(S.admin, 'POST', '/class-admin/delete', { ids, confirm: 'DELETE' });
    const now = await counts();
    for (const name of ['Class', 'Homework', 'Submission', 'Quiz', 'QuizQA', 'QuizResult', 'Announcement', 'Attendance', 'StuAssignToClass']) assert.equal(now[name], 1, name);
    assert.equal(now.User, 8); assert.equal(now.Message, 2); assert.equal(now.ParentsChild, 2);
  });

  test('deleting accounts with their data never reaches admins', async () => {
    await seed();
    const list = await ok(S.admin, 'GET', `/platform/users?type=teacher&schoolId=${S.a._id}`);
    assert.deepEqual(list.data.map((row) => [row.Id, row.school]), [['tA', 'School A']]);
    assert.equal((await ok(S.admin, 'GET', '/platform/users?q=boss')).meta.total, 0, 'admins are not listed');
    assert.equal((await call(S.adminA, 'GET', '/platform/users')).status, 403);
    assert.equal((await call(S.admin, 'POST', '/platform/users/delete', { ids: [String(S.adminA._id)], confirm: 'DELETE' })).status, 404);
    assert.equal((await call(S.adminA, 'POST', '/platform/users/delete', { ids: [String(S.sA._id)], confirm: 'DELETE' })).status, 403);
    await ok(S.admin, 'POST', '/platform/users/delete', { ids: [String(S.tA._id)], confirm: 'DELETE' });
    const now = await counts();
    assert.equal(now.User, 7); assert.equal(now.Class, 1); assert.equal(now.Room, 1); assert.equal(now.Message, 1); assert.equal(now.CallLog, 1);
    await ok(S.admin, 'POST', '/platform/users/delete', { ids: [String(S.sB._id), String(S.pB._id)], confirm: 'DELETE' });
    const later = await counts();
    assert.equal(later.Submission, 0); assert.equal(later.Class, 1); assert.equal(later.ParentsChild, 1); assert.equal(later.Message, 0);
  });

  test('reset needs the typed word and password, honours scope and school, and keeps the platform', async () => {
    await seed();
    const body = { scopes: ['assignments', 'assessments', 'messages'], schoolId: String(S.a._id), confirm: 'RESET', password: 'password1' };
    for (const who of [S.adminA, S.tA]) assert.equal((await call(who, 'POST', '/platform/reset', body)).status, 403);
    assert.equal((await call(S.admin, 'POST', '/platform/reset', { ...body, confirm: 'yes' })).status, 400);
    assert.equal((await call(S.admin, 'POST', '/platform/reset', { ...body, password: 'wrong' })).status, 403);
    assert.equal((await call(S.admin, 'POST', '/platform/reset', { ...body, scopes: ['everything'] })).status, 400);
    const before = await counts();
    await ok(S.admin, 'POST', '/platform/reset/preview', body);
    assert.deepEqual(await counts(), before, 'preview changes nothing');
    await ok(S.admin, 'POST', '/platform/reset', body);
    let now = await counts();
    for (const name of ['Homework', 'Submission', 'Quiz', 'QuizQA', 'QuizResult', 'Room', 'Message', 'CallLog']) assert.equal(now[name], 1, name);
    assert.equal(now.Class, 2); assert.equal(now.User, 8);
    await model('LibraryResource').create({ title: 'Keep', grades: ['4'], subject: 'math', type: 'link', createdBy: S.admin._id });
    await ok(S.admin, 'POST', '/platform/reset', { scopes: ['grades', 'assignments', 'assessments', 'messages', 'announcements', 'activity', 'classes', 'students', 'parents', 'teachers'], confirm: 'RESET', password: 'password1' });
    now = await counts();
    const { User, School, LearningTip, LibraryResource, ...rest } = now;
    assert.deepEqual([User, School, LearningTip, LibraryResource], [2, 2, 2, 1]);
    assert.ok(Object.values(rest).every((count) => count === 0), JSON.stringify(rest));
    assert.equal(await model('Audit').countDocuments({ action: 'admin.data-reset' }), 2);
  });

  test('forgot password works from request to new sign-in, also with one email on two accounts', async () => {
    await seed();
    await user('tA-parent', 'parent', S.a._id, { email: 'ta@example.test' });
    mails.length = 0;
    const generic = (await ok(null, 'POST', '/users/forgot-password', { email: 'nobody@example.test' })).message;
    assert.equal(mails.length, 0);
    assert.equal((await ok(null, 'POST', '/users/forgot-password', { email: 'TA@example.TEST' })).message, generic);
    assert.equal(mails.length, 1);
    const code = mails[0].html.match(/ID tA\): <strong>(\d{8})/)[1];
    assert.match(mails[0].html, /ID tA-parent\)/);
    assert.equal((await call(null, 'POST', '/users/reset-password', { email: 'ta@example.test', code: '00000000', newPassword: 'brandnew1' })).status, 400);
    await ok(null, 'POST', '/users/reset-password', { email: 'ta@example.test', code, newPassword: 'brandnew1' });
    assert.equal((await call(null, 'POST', '/users/reset-password', { email: 'ta@example.test', code, newPassword: 'brandnew2' })).status, 400, 'a code works once');
    assert.equal((await call(null, 'POST', '/users/login', { Id: 'tA', password: 'password1' })).status, 401);
    const byId = await ok(null, 'POST', '/users/login', { Id: 'tA', password: 'brandnew1' });
    const days = (session) => { const { exp, iat } = jwt.decode(session.data.token); return (exp - iat) / 86400; };
    assert.equal(days(byId), 7);
    assert.equal(days(await ok(null, 'POST', '/users/login', { Id: 'tA', password: 'brandnew1', remember: true })), 30);
    assert.match(JSON.stringify(await ok(null, 'POST', '/users/login', { Id: 'ta@EXAMPLE.test', password: 'brandnew1' })), /"Id":"tA"/);
    assert.match(JSON.stringify(await ok(null, 'POST', '/users/login', { Id: 'ta@example.test', password: 'password1' })), /"Id":"tA-parent"/);
    assert.equal((await call(null, 'POST', '/users/login', { Id: '.*@.*', password: 'password1' })).status, 401);
    mailFails = true;
    try { assert.equal((await ok(null, 'POST', '/users/forgot-password', { email: 'tb@example.test' })).message, generic); } finally { mailFails = false; }
  });

  test('chat, draft and announcement translation in both directions', async () => {
    await seed();
    const languages = (await ok(S.pA, 'GET', '/message/languages')).data;
    assert.equal(languages.available, true); assert.deepEqual(languages.languages.map((item) => item.name), ['English', 'Spanish', 'French', 'Afrikaans']);
    assert.equal(languages.names.bn, 'Bengali (Bangla)');
    const incoming = JSON.stringify(await ok(S.pA, 'POST', '/message/translate', { messageIds: [String(S.mA._id)] }));
    assert.match(incoming, /\[es\] Hello parent/); assert.match(incoming, /"sourceLang":"en"/);
    assert.match(JSON.stringify(await ok(S.tA, 'POST', '/message/translate-text', { text: 'Good job', lang: 'es' })), /\[es\] Good job/);
    for (const lang of ['fr', 'af']) assert.match(JSON.stringify(await ok(S.tA, 'POST', '/message/translate-text', { text: 'Good job', lang })), new RegExp(`\\[${lang}\\] Good job`));
    for (const lang of ['xx', 'bn']) assert.equal((await call(S.tA, 'POST', '/message/translate-text', { text: 'Good job', lang })).status, 400);
    // Someone who chose Bengali earlier reads English and can still use their account.
    const earlier = await user('earlier', 'parent', S.a._id, { language: 'bn' });
    assert.equal((await ok(earlier, 'GET', '/users/me')).data.language, 'en');
    await ok(earlier, 'PUT', `/users/${earlier._id}`, { username: 'New name' });
    const news = JSON.stringify(await ok(S.pA, 'POST', '/feed/announcements/translate', { announcementIds: [String(S.nA._id)], studentId: String(S.sA._id) }));
    assert.match(news, /\[es\] Bring lunch/);
    const foreign = await call(S.pB, 'POST', '/feed/announcements/translate', { announcementIds: [String(S.nA._id)], studentId: String(S.sB._id) });
    assert.doesNotMatch(JSON.stringify(foreign.body), /lunch/);
    assert.doesNotMatch(JSON.stringify((await call(S.pB, 'POST', '/message/translate', { messageIds: [String(S.mA._id)] })).body), /Hello/);
  });

  test('the starter content file imports without errors and covers every grade and subject', async () => {
    await seed();
    const csv = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../docs/library-starter-content.csv'), 'utf8');
    const check = (await ok(S.admin, 'POST', '/library/import', { csv, commit: false })).data;
    assert.deepEqual(check.rows.filter((row) => row.status === 'error'), []);
    assert.equal((await ok(S.admin, 'GET', '/library/manage')).meta.total, 0, 'a check saves nothing');
    const done = (await ok(S.admin, 'POST', '/library/import', { csv, commit: true, publish: true, rightsConfirmed: true })).data;
    assert.equal(done.created, check.total);
    for (const subject of ['math', 'science', 'social_studies', 'ela']) for (const grade of ['PK', 'K', ...Array.from({ length: 12 }, (_, i) => String(i + 1))]) {
      const { total } = (await ok(S.sA, 'GET', `/library?subject=${subject}&grade=${grade}`)).meta;
      assert.ok(total > 0, `nothing for ${subject} ${grade}`);
    }
  });

  test('library: submit, approve, visibility, search and recommendations', async () => {
    await seed();
    const item = { title: 'Fractions practice', grades: ['3-5'], subject: 'Math', topic: 'Fractions', standard: 'TEKS 4.3E', type: 'practice', questions: 'What is 1/5 + 2/5? | 2/5 | 3/5 | B\nWhy? | Same size pieces', rightsConfirmed: true };
    for (const who of [S.sA, S.pA]) assert.equal((await call(who, 'POST', '/library', item)).status, 403);
    assert.equal((await call(S.tA, 'POST', '/library', { ...item, rightsConfirmed: false })).status, 400);
    assert.equal((await call(S.tA, 'POST', '/library', { ...item, links: ['javascript:alert(1)'] })).status, 400);
    const made = (await ok(S.tA, 'POST', '/library', { ...item, status: 'published', featured: true })).data;
    assert.equal(made.status, 'pending'); assert.equal(made.featured, false); assert.deepEqual(made.grades, ['3', '4', '5']);
    assert.equal((await ok(S.sA, 'GET', '/library')).meta.total, 0);
    assert.equal((await call(S.sA, 'GET', `/library/${made._id}`)).status, 404);
    for (const who of [S.tA, S.adminA]) assert.equal((await call(who, 'POST', '/library/bulk', { ids: [made._id], action: 'publish' })).status, 403);
    assert.equal((await ok(S.admin, 'GET', '/library/manage?status=pending')).meta.pending, 1);
    assert.equal((await call(S.admin, 'POST', '/library/bulk', { ids: [made._id], action: 'reject' })).status, 400);
    await ok(S.admin, 'POST', '/library/bulk', { ids: [made._id], action: 'publish' });
    const guide = (await ok(S.admin, 'POST', '/library', { title: 'Parent guide', grades: 'K;1', subject: 'ela', type: 'guide', audience: 'parent', body: 'Read together', language: 'es', status: 'published', rightsConfirmed: true })).data;
    assert.equal((await ok(S.sA, 'GET', '/library')).meta.total, 1);
    assert.equal((await call(S.sA, 'GET', `/library/${guide._id}`)).status, 404);
    assert.equal((await ok(S.pA, 'GET', '/library')).meta.total, 2);
    for (const [query, total] of [['grade=4', 1], ['grade=9', 0], ['subject=ela', 1], ['language=es', 1], ['type=guide', 1], ['standard=4.3', 1], ['topic=frac', 1], ['q=practice%20fractions', 1], ['q=.*', 0]]) assert.equal((await ok(S.pA, 'GET', `/library?${query}`)).meta.total, total, query);
    assert.deepEqual((await ok(S.pA, 'GET', '/library/facets')).data.languages, ['en', 'es']);
    const full = (await ok(S.sA, 'GET', `/library/${made._id}`)).data;
    assert.equal(full.questions[0].answer, 1); assert.equal(full.createdBy, undefined);
    const mine = (await ok(S.sA, 'GET', '/library/recommended')).data;
    assert.match(mine[0].reason, /More practice for/); assert.equal(mine[0].resources[0].title, 'Fractions practice');
    assert.equal((await ok(S.pA, 'GET', `/library/recommended?studentId=${S.sA._id}`)).data.length, mine.length);
    assert.equal((await call(S.pA, 'GET', `/library/recommended?studentId=${S.sB._id}`)).status, 403);
    assert.equal((await ok(S.tA, 'POST', '/library/suggest', { text: 'Adding fractions with like denominators', subject: 'Mathematics', grade: 4 })).data.length, 1);
    assert.equal((await ok(S.tA, 'POST', '/library/suggest', { text: 'Photosynthesis in plants', subject: 'Math', grade: 4 })).data.length, 0);
    assert.equal((await call(S.tB, 'PATCH', `/library/${made._id}`, { title: 'x' })).status, 403);
    assert.equal((await call(S.tA, 'DELETE', `/library/${made._id}`)).status, 409);
    assert.equal((await ok(S.tA, 'PATCH', `/library/${made._id}`, { title: 'Fractions practice 2' })).data.status, 'pending');
    assert.equal((await ok(S.sA, 'GET', '/library')).meta.total, 0);
  });

  test('exemplar library: six tabs, objective, sharing, saves and standards', async () => {
    await seed();
    const total = async (who, path) => (await ok(who, 'GET', path)).meta.total;
    // The verified list: checked first, then saved, then corrected by a second upload.
    const list = 'framework,code,grades,subject,topic,objective\nTEKS,TEKS 6.4(B),6,Math,Ratios and Rates,Use ratios to compare\nNGSS,MS-PS1-1,6-8,Math,x,y\nTEKS,6.10(A),6,Math,Equations,Write equations\nTEKS,6.10(A),6,Math,Equations,Again';
    for (const who of [S.tA, S.adminA, S.sA]) assert.equal((await call(who, 'POST', '/library/standards/import', { csv: list, commit: true })).status, 403);
    const check = (await ok(S.admin, 'POST', '/library/standards/import', { csv: list })).data;
    assert.deepEqual([check.ready, check.failed, await model('AcademicStandard').countDocuments()], [2, 2, 0]);
    assert.match(check.errors[0].error, /NGSS does not cover/);
    assert.equal((await ok(S.admin, 'POST', '/library/standards/import', { csv: list, commit: true })).data.created, 2);
    assert.equal((await ok(S.admin, 'POST', '/library/standards/import', { csv: list, commit: true })).data.updated, 2);
    assert.equal((await ok(S.admin, 'GET', '/library/standards/summary')).data.teks, 2);
    assert.equal((await ok(S.admin, 'POST', '/library/standards/import', { csv: await ok(S.admin, 'GET', '/library/standards/template') })).data.failed, 0);
    assert.equal((await ok(S.tA, 'GET', '/library/standards?framework=teks&grade=6&subject=math&q=ratio')).data[0].code, '6.4(B)');

    const base = { title: 'Ratios', grades: '6', subject: 'math', type: 'exemplar', framework: 'TEKS', standard: 'TEKS 6.4(B)', topic: 'Ratios and Rates', exemplar: 'Because 2 x 3 = 6', rightsConfirmed: true };
    const add = async (who, extra) => (await ok(who, 'POST', '/library', { ...base, ...extra })).data;
    const model1 = await add(S.admin, { status: 'published' });
    assert.deepEqual([model1.standard, model1.objective, model1.exemplarKind], ['6.4(B)', 'Use ratios to compare', 'teacher']);
    for (const [bad, why] of [[{ framework: 'ngss' }, 'subject'], [{ framework: 'abc' }, 'framework'], [{ exemplarKind: 'song' }, 'kind'], [{ exemplarKind: 'video' }, 'video link'], [{ exemplarKind: 'student' }, 'permission'], [{ relatedTo: 'x', type: 'rubric' }, 'related']]) {
      assert.equal((await call(S.tA, 'POST', '/library', { ...base, ...bad })).status, 400, why);
    }
    await add(S.admin, { title: 'Steps', exemplarKind: 'Step-by-Step', objective: 'My own objective', status: 'published' });
    const student = await add(S.admin, { title: 'Work', exemplarKind: 'student', exemplarLevel: 'meets', studentWorkConfirmed: true, status: 'published' });
    assert.equal(student.exemplarLevel, 'meets');
    await add(S.admin, { title: 'Other', standard: '6.40(B)', exemplarKind: 'annotated', status: 'published' });
    const scope = 'framework=teks&grade=6&subject=math&standard=6.4';
    assert.equal(await total(S.sA, `/library?type=exemplar&${scope}`), 3);
    assert.equal(await total(S.sA, `/library?type=exemplar&${scope}&exemplarKind=step_by_step`), 1);
    assert.equal(await total(S.sA, `/library?objective=My%20own`), 1);
    const facets = (await ok(S.sA, 'GET', `/library/facets?${scope}`)).data;
    assert.deepEqual(facets.exemplarKinds, { teacher: 1, step_by_step: 1, annotated: 0, video: 0, student: 1, error_analysis: 0 });
    // The author's own objective is offered next to the verified one.
    const choices = (await ok(S.sA, 'GET', '/library/standards?framework=teks&grade=6&subject=math')).data;
    assert.deepEqual(choices.map((row) => [row.code, row.verified]), [['6.4(B)', true], ['6.10(A)', true], ['6.4(B)', false], ['6.40(B)', false]]);

    // School: after approval, only that school. The parent counts through the child.
    await model('User').updateOne({ _id: S.pA._id }, { $set: { schoolId: null } });
    const rubric = await add(S.tA, { title: 'Rubric', type: 'rubric', visibility: 'school', relatedTo: model1._id, body: 'Four levels' });
    assert.equal(rubric.status, 'pending'); assert.equal(rubric.exemplarKind, '');
    await ok(S.admin, 'POST', '/library/bulk', { ids: [rubric._id], action: 'publish' });
    for (const [who, status] of [[S.sA, 200], [S.pA, 200], [S.adminA, 200], [S.admin, 200], [S.sB, 404], [S.pB, 404], [S.tB, 404]]) assert.equal((await call(who, 'GET', `/library/${rubric._id}`)).status, status, who.Id);
    assert.equal(await total(S.sB, '/library?type=rubric'), 0);
    assert.equal((await ok(S.sA, 'GET', `/library/${model1._id}`)).data.related[0].title, 'Rubric');
    assert.ok(!(await ok(S.sB, 'GET', `/library/${model1._id}`)).data.related.some((row) => row.title === 'Rubric'));

    // Private: no approval and nobody else, including the admin.
    const own = await add(S.tA, { title: 'My notes', type: 'lesson plan', visibility: 'private', body: 'Plan' });
    assert.equal(own.status, 'draft'); assert.equal(own.type, 'lesson_plan');
    assert.equal(await total(S.tA, '/library/manage?type=lesson_plan'), 1);
    assert.equal(await total(S.admin, '/library/manage?type=lesson_plan'), 0);
    for (const who of [S.admin, S.adminA, S.tB, S.sA]) assert.equal((await call(who, 'GET', `/library/${own._id}`)).status, 404);
    assert.equal((await call(S.admin, 'PATCH', `/library/${own._id}`, { title: 'x' })).status, 404);
    await ok(S.admin, 'POST', '/library/bulk', { ids: [own._id], action: 'publish' });
    assert.equal(await total(S.tB, '/library?type=lesson_plan'), 0);
    assert.equal((await call(S.admin, 'PATCH', `/library/${rubric._id}`, { visibility: 'private' })).status, 400);
    assert.equal((await ok(S.admin, 'PATCH', `/library/${rubric._id}`, { title: 'Rubric 2' })).data.visibility, 'school');
    assert.equal((await call(S.sA, 'GET', `/library/${rubric._id}`)).status, 200, 'an admin edit keeps the school');

    // My Library.
    for (const id of [model1._id, rubric._id, rubric._id]) await ok(S.sA, 'PUT', `/library/${id}/save`);
    assert.equal((await call(S.sB, 'PUT', `/library/${rubric._id}/save`)).status, 404);
    assert.equal(await total(S.sA, '/library/saved'), 2); assert.equal(await total(S.sA, '/library/saved?type=rubric'), 1); assert.equal(await total(S.sB, '/library/saved'), 0);
    assert.equal((await ok(S.sA, 'GET', `/library/${rubric._id}`)).data.saved, true);
    assert.equal((await ok(S.sA, 'GET', '/library?type=rubric')).data[0].saved, true);
    await ok(S.tA, 'PATCH', `/library/${rubric._id}`, { visibility: 'private' });
    assert.equal(await total(S.sA, '/library/saved'), 1, 'a saved item that became private disappears');
    await ok(S.sA, 'DELETE', `/library/${model1._id}/save`);
    assert.equal(await total(S.sA, '/library/saved'), 0);

    // Deleting the teacher takes private items and bookmarks, not shared ones.
    await ok(S.tA, 'PUT', `/library/${model1._id}/save`);
    const { planUsers, runPlan } = require('../../src/services/purge.service');
    await runPlan(await planUsers(new Map(), [S.tA._id]));
    assert.equal(await model('LibraryResource').countDocuments({ createdBy: S.tA._id }), 0);
    assert.equal(await model('LibraryResource').countDocuments(), 4);
    assert.equal(await model('LibrarySave').countDocuments({ userId: S.tA._id }), 0);
    assert.equal((await ok(S.admin, 'DELETE', '/library/standards/teks')).data.count, 2);
  });

  test('student support: EB and SPED sections, levels, staff by default, facets', async () => {
    await seed();
    const base = { title: 'S', grades: '3', subject: 'math', type: 'strategy', body: 'Text', status: 'published', rightsConfirmed: true };
    const add = async (extra) => (await ok(S.admin, 'POST', '/library', { ...base, ...extra })).data;
    const stems = await add({ title: 'Stems', supports: ['eb'], supportItems: ['sentence_stems', 'accommodations'], languageLevels: ['beginning'] });
    assert.deepEqual([stems.supportItems, stems.audience], [['sentence_stems'], ['teacher']], 'an item of another section is dropped');
    await add({ title: 'Both', supports: 'sped;eb', supportItems: 'accommodations' });
    const sped = await add({ title: 'Extra time', supports: 'sped', languageLevels: 'beginning', audience: 'teacher;student' });
    assert.deepEqual(sped.languageLevels, []);
    await add({ title: 'Plain' });
    for (const bad of [{ supports: 'other' }, { supports: 'eb', supportItems: 'x' }, { supports: 'eb', languageLevels: 'fluent' }]) assert.equal((await call(S.admin, 'POST', '/library', { ...base, ...bad })).status, 400);
    for (const [query, total] of [['supports=eb', 2], ['supports=sped', 2], ['supports=eb,sped', 3], ['supports=eb&languageLevel=beginning', 2], ['supports=eb&languageLevel=advanced', 1], ['supports=sped&supportItem=accommodations', 1], ['supports=intervention', 0], ['', 4]]) {
      assert.equal((await ok(S.tA, 'GET', `/library?${query}`)).meta.total, total, query);
    }
    const facets = (await ok(S.tA, 'GET', '/library/facets?grade=3&subject=math')).data;
    assert.deepEqual([facets.supportTotal, facets.supports], [3, { eb: 2, sped: 2, differentiation: 0, intervention: 0 }]);
    assert.equal((await ok(S.sA, 'GET', '/library?supports=eb,sped')).meta.total, 1, 'students see only what was meant for them');
    await ok(S.tA, 'PUT', `/library/${stems._id}/save`);
    assert.equal((await ok(S.tA, 'GET', '/library/saved?supports=eb,sped,differentiation,intervention')).meta.total, 1);
    const cleared = (await ok(S.admin, 'PATCH', `/library/${stems._id}`, { supports: '' })).data;
    assert.deepEqual([cleared.supports, cleared.supportItems, cleared.languageLevels], [[], [], []]);
    assert.equal((await ok(S.admin, 'PATCH', `/library/${sped._id}`, { title: 'Time' })).data.supports[0], 'sped', 'an edit that does not mention supports keeps them');
  });

  test('library upload accepts PowerPoint, and still refuses programs', () => {
    const { libraryFileAllowed, attachmentAllowed } = require('../../src/middlewares/attachmentUpload.middleware');
    const slides = { originalname: 'Lesson.PPTX', mimetype: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
    assert.equal(libraryFileAllowed(slides), true); assert.equal(attachmentAllowed(slides), false);
    assert.equal(libraryFileAllowed({ originalname: 'a.exe', mimetype: 'application/octet-stream' }), false);
    assert.equal(libraryFileAllowed({ originalname: 'a.pptx', mimetype: 'text/html' }), false);
  });

  test('library CSV: check first, then import, skipping bad and repeated rows', async () => {
    await seed();
    const template = await ok(S.admin, 'GET', '/library/template');
    const check = (await ok(S.admin, 'POST', '/library/import', { csv: template })).data;
    assert.equal(check.failed, 0, JSON.stringify(check.rows)); assert.equal(await model('LibraryResource').countDocuments(), 0);
    const csv = 'title,grades,subject,type,url,language\nA,PK-2,Reading,video,https://www.youtube.com/watch?v=abcdefghijk,es\nB,4,Art,link,https://example.org,\nC,4,Math,link,ftp://x,\nA,1,ELA,video,https://youtu.be/abcdefghijk,es\n';
    assert.equal((await call(S.admin, 'POST', '/library/import', { csv, commit: true })).status, 400);
    const done = (await ok(S.admin, 'POST', '/library/import', { csv, commit: true, publish: true, rightsConfirmed: true })).data;
    assert.deepEqual(done.rows.map((row) => row.status), ['created', 'error', 'error', 'error']);
    assert.equal((await model('LibraryResource').findOne().lean()).links[0].kind, 'youtube');
    assert.match((await ok(S.admin, 'POST', '/library/import', { csv, commit: false })).data.rows[0].error, /Already/);
    assert.equal((await call(S.admin, 'POST', '/library/import', { csv: 'foo,bar\n1,2' })).status, 400);
  });

  test('link check refuses private addresses and records problems', async () => {
    await seed();
    const { isPrivateAddress } = require('../../src/services/linkCheck.service');
    for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '::1', 'fd00::1', '::ffff:10.0.0.1', '::ffff:7f00:1']) assert.equal(isPrivateAddress(ip), true, ip);
    for (const ip of ['8.8.8.8', '2606:4700::1111']) assert.equal(isPrivateAddress(ip), false, ip);
    await model('LibraryResource').create({ title: 'Local', grades: ['4'], subject: 'math', type: 'link', links: [{ url: `${base}/health` }, { url: 'http://localhost/x' }], createdBy: S.admin._id });
    const result = (await ok(S.admin, 'POST', '/library/check-links', {})).data;
    assert.deepEqual([result.checked, result.broken, result.remaining], [1, 1, 0]);
    assert.match((await model('LibraryResource').findOne().lean()).linkProblems.join(), /Not a public web address/);
    assert.equal((await call(S.tA, 'POST', '/library/check-links', {})).status, 403);
  });

  test('service status reports missing AI key and working email without exposing keys', async () => {
    await seed();
    const { data } = await ok(S.admin, 'GET', '/platform/status');
    assert.deepEqual(data.map((row) => [row.key, row.ok]), [['openai', false], ['google', true], ['email', true], ['storage', true]]);
    assert.doesNotMatch(JSON.stringify(data), /google-test-key/);
    assert.equal((await call(S.adminA, 'GET', '/platform/status')).status, 403);
  });
}
