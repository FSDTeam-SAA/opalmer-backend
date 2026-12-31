// Client round Dec-25: account registration is not a public/bot surface any
// more, and the saved language preference accepts every language the app offers.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-secret-not-for-deployment';
require('ts-node/register/transpile-only');
const express = require('express');
const { User } = require('../src/models/user.model');
const school = require('../src/models/school.model').default;
const notifications = require('../src/sockets/notification.service');
const { SUPPORTED_LANGUAGES } = require('../src/constants/languages');
const { updateUser } = require('../src/controllers/user.controller');

const ids = {
  admin: '507f1f77bcf86cd799439a01',
  administrator: '507f1f77bcf86cd799439a02',
  teacher: '507f1f77bcf86cd799439a03',
  parent: '507f1f77bcf86cd799439a04',
  school: '507f1f77bcf86cd799439a05',
  otherSchool: '507f1f77bcf86cd799439a06',
  created: '507f1f77bcf86cd799439a07',
};
const base = { isActive: true, state: 'active', tokenVersion: 0 };
const users = {
  [ids.admin]: { ...base, _id: ids.admin, role: 'admin', type: 'teacher' },
  [ids.administrator]: { ...base, _id: ids.administrator, role: 'administrator', type: 'teacher', schoolId: ids.school },
  [ids.teacher]: { ...base, _id: ids.teacher, role: 'user', type: 'teacher', schoolId: ids.school },
  [ids.parent]: { ...base, _id: ids.parent, role: 'user', type: 'parent', schoolId: ids.school },
};
const tokenFor = id => jwt.sign({ userId: id, purpose: 'access', tokenVersion: 0 }, process.env.JWT_SECRET);

async function withRegisterServer(fn) {
  const originals = [User.findById, User.findOne, User.create, school.findById, school.findOne, notifications.createNotification];
  const created = [];
  // Works for both `await User.findById(id)` (auth) and `.select(...)` (school lookup).
  User.findById = id => { const row = users[String(id)] ?? null; const p = Promise.resolve(row); p.select = async () => row; return p; };
  User.findOne = async () => null;
  User.create = async doc => { created.push(doc); return { ...doc, _id: ids.created, created_at: new Date() }; };
  school.findById = async id => ([ids.school, ids.otherSchool].includes(String(id)) ? { _id: String(id) } : null);
  school.findOne = async () => null;
  notifications.createNotification = async () => undefined;
  const app = express();
  app.use(express.json());
  app.use('/users', require('../src/routes/user.routes').default);
  app.use((error, req, res, next) => res.status(error.statusCode || 500).json({ message: error.message }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/users/register';
  const post = (body, id) => fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(id ? { Authorization: 'Bearer ' + tokenFor(id) } : {}) },
    body: JSON.stringify(body),
  });
  try { await fn({ post, created }); }
  finally {
    await new Promise(resolve => server.close(resolve));
    [User.findById, User.findOne, User.create, school.findById, school.findOne, notifications.createNotification] = originals;
  }
}

const newStudent = { username: 'New Student', Id: 'S-1001', password: 'Secret123!', type: 'student' };

test('POST /users/register without a token is rejected with 401 and creates nothing', async () => {
  await withRegisterServer(async ({ post, created }) => {
    const response = await post({ ...newStudent, schoolId: ids.school });
    assert.equal(response.status, 401);
    assert.equal(created.length, 0);
  });
});

test('POST /users/register as a parent or a teacher is rejected with 403', async () => {
  await withRegisterServer(async ({ post, created }) => {
    for (const id of [ids.parent, ids.teacher]) {
      const response = await post({ ...newStudent, schoolId: ids.school }, id);
      assert.equal(response.status, 403, users[id].type);
    }
    assert.equal(created.length, 0);
  });
});

test('POST /users/register as Admin creates the account (active, role user)', async () => {
  await withRegisterServer(async ({ post, created }) => {
    const response = await post({ ...newStudent, schoolId: ids.otherSchool }, ids.admin);
    assert.equal(response.status, 201);
    assert.equal(created.length, 1);
    assert.equal(created[0].role, 'user');
    assert.equal(created[0].type, 'student');
    assert.equal(String(created[0].schoolId), ids.otherSchool);
    assert.equal(created[0].state, undefined);
  });
});

test('an administrator can only register users in their own school', async () => {
  await withRegisterServer(async ({ post, created }) => {
    const denied = await post({ ...newStudent, schoolId: ids.otherSchool }, ids.administrator);
    assert.equal(denied.status, 403);
    assert.equal(created.length, 0);
    const ok = await post({ ...newStudent }, ids.administrator);
    assert.equal(ok.status, 201);
    assert.equal(String(created[0].schoolId), ids.school);
  });
});

test('register cannot mint admin or administrator accounts', async () => {
  await withRegisterServer(async ({ post, created }) => {
    for (const role of ['admin', 'administrator']) {
      const response = await post({ ...newStudent, role, schoolId: ids.school }, ids.admin);
      assert.equal(response.status, 400, role);
    }
    assert.equal(created.length, 0);
  });
});

test('user model accepts every known language, offered or not, and rejects others', async () => {
  const offered = [...SUPPORTED_LANGUAGES];
  // Accounts that saved one of these earlier must stay valid.
  for (const code of ['en', 'en-GB', 'bn', 'fr', 'de', 'zh', 'ja', 'ko', 'ru', 'it', 'es']) assert.ok(offered.includes(code), code);
  const path = User.schema.path('language');
  assert.deepEqual(path.enumValues, offered);
  for (const language of offered) {
    const doc = new User({ username: 'x', Id: 'x', password: 'x', type: 'parent', language });
    assert.equal(doc.validateSync()?.errors?.language, undefined, language);
  }
  const bad = new User({ username: 'x', Id: 'x', password: 'x', type: 'parent', language: 'xx' });
  assert.ok(bad.validateSync().errors.language);
});

test('PUT /users/:id saves a supported language and rejects an unknown one with 400', async () => {
  const self = { ...users[ids.parent] };
  const originals = [User.findById, User.findByIdAndUpdate];
  let saved;
  User.findById = () => ({ select: async () => self });
  User.findByIdAndUpdate = (id, update) => { saved = update; return { select: async () => ({ ...self, ...update }) }; };
  const call = body => new Promise(resolve => {
    const res = { status(code) { this.code = code; return this; }, json(payload) { resolve({ code: this.code, payload }); return this; } };
    updateUser({ user: self, params: { id: ids.parent }, body }, res, error => resolve({ error }));
  });
  try {
    const ok = await call({ language: 'af' });
    assert.equal(ok.code, 200);
    assert.equal(saved.language, 'af');
    assert.equal((await call({ language: 'en-GB' })).code, 200);
    assert.equal(saved.language, 'en', 'older apps still send UK English');
    for (const language of ['klingon', 'bn']) assert.equal((await call({ language })).error.statusCode, 400, language);
  } finally { [User.findById, User.findByIdAndUpdate] = originals; }
});
