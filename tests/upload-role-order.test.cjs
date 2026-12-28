// Uploads must not be written to disk before the caller is signed in and has
// a role that may write: `protect` plus a cheap role check run BEFORE multer,
// and `resourceAccess` keeps the detailed checks after it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
require('ts-node/register/transpile-only');
const { protect } = require('../src/middlewares/auth.middleware');
const quizRouter = require('../src/routes/quiz.routes').default;
const tipRouter = require('../src/routes/learningTip.routes').default;

const routeOf = (router, method, path) => router.stack
  .map(layer => layer.route)
  .find(route => route && route.path === path && route.methods[method]);

const names = route => route.stack.map(layer => layer.handle === protect ? 'protect' : layer.name);

const writes = [
  ['quizzes', quizRouter, 'post', '/'],
  ['quizzes', quizRouter, 'put', '/:quizId'],
  ['learning tips', tipRouter, 'post', '/'],
  ['learning tips', tipRouter, 'patch', '/:id'],
];

test('quiz and learning-tip writes check sign-in and role before multer runs', () => {
  for (const [label, router, method, path] of writes) {
    const route = routeOf(router, method, path);
    assert.ok(route, `${label} ${method} ${path}`);
    const order = names(route);
    const protectAt = order.indexOf('protect');
    const multerAt = order.indexOf('multerMiddleware');
    assert.ok(protectAt >= 0, `${label} ${method} ${path}: protect missing (${order})`);
    assert.ok(multerAt > protectAt + 1, `${label} ${method} ${path}: a role check must sit between protect and multer (${order})`);
    // resourceAccess still runs after the upload for the detailed checks.
    assert.ok(order.length - 1 > multerAt + 1, `${label} ${method} ${path}: resourceAccess must follow multer (${order})`);
  }
});

test('route sources keep protect + role check ahead of the upload middleware', () => {
  const quiz = fs.readFileSync(require.resolve('../src/routes/quiz.routes.ts'), 'utf8');
  assert.match(quiz, /const quizWriters = \[protect, authorizeTypes\('teacher'\), authorizeRoles\('user', 'administrator'\)\]/);
  assert.match(quiz, /router\.post\('\/', \.\.\.quizWriters, quizFiles, resourceAccess\("quizzes"\)/);
  assert.match(quiz, /router\.put\('\/:quizId', \.\.\.quizWriters, quizFiles, resourceAccess\("quizzes"\)/);
  const tips = fs.readFileSync(require.resolve('../src/routes/learningTip.routes.ts'), 'utf8');
  assert.match(tips, /const tipWriters = \[protect, authorizeTypes\('teacher'\)\]/);
  assert.match(tips, /router\.post\('\/', \.\.\.tipWriters, tipFiles, resourceAccess\("learning-tips"\)/);
  assert.match(tips, /router\.patch\('\/:id', \.\.\.tipWriters, tipFiles, resourceAccess\("learning-tips"\)/);
});

// A multipart request object that multer cannot read: if multer ran before
// the role check the request would fail with something other than a 403.
const handle = (router, method, url, user) => new Promise(resolve => router.handle({
  method: method.toUpperCase(), url, user,
  headers: { 'content-type': 'multipart/form-data; boundary=x', 'transfer-encoding': 'chunked' },
  query: {}, params: {}, body: {},
}, {}, resolve));

test('parents and students are refused before any file is parsed', async () => {
  for (const user of [{ _id: 'p', role: 'user', type: 'parent' }, { _id: 's', role: 'user', type: 'student' }]) {
    for (const [label, router, method, path] of writes) {
      const url = path.replace(':quizId', 'q1').replace(':id', 't1');
      const error = await handle(router, method, url, user);
      assert.equal(error?.statusCode, 403, `${user.type} ${label} ${method} ${url}`);
    }
  }
});

test('Admin cannot write assessments (teacher account required) but may write learning tips', async () => {
  const admin = { _id: 'a', role: 'admin' };
  for (const [method, url] of [['post', '/'], ['put', '/q1']]) {
    const error = await handle(quizRouter, method, url, admin);
    assert.equal(error?.statusCode, 403, `admin quiz ${method}`);
  }
  // Learning tips: the cheap check lets admins through (resourceAccess decides the rest).
  const tipRoute = routeOf(tipRouter, 'post', '/');
  const roleCheck = tipRoute.stack[1].handle;
  for (const user of [{ role: 'admin' }, { role: 'administrator' }, { role: 'user', type: 'teacher' }]) {
    const error = await new Promise(resolve => roleCheck({ user }, {}, resolve));
    assert.equal(error, undefined, JSON.stringify(user));
  }
});

test('teachers and administrators pass the quiz role checks; protect is a no-op when already signed in', async () => {
  const route = routeOf(quizRouter, 'post', '/');
  const checks = route.stack.slice(0, 3).map(layer => layer.handle);
  for (const user of [{ role: 'user', type: 'teacher' }, { role: 'administrator' }]) {
    const req = { user, headers: {} };
    for (const check of checks) {
      const error = await new Promise(resolve => check(req, {}, resolve));
      assert.equal(error, undefined, JSON.stringify(user));
    }
    // resourceAccess calls protect again: with req.user set it must not need a token.
    const again = await new Promise(resolve => protect(req, {}, resolve));
    assert.equal(again, undefined);
    assert.equal(req.user, user);
  }
  // Without a session the request stops at protect with a 401.
  const error = await new Promise(resolve => quizRouter.handle({ method: 'POST', url: '/', headers: {}, query: {}, params: {}, body: {} }, {}, resolve));
  assert.equal(error?.statusCode, 401);
});
