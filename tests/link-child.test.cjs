const { test } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node/register/transpile-only');
const link = require('../src/utils/linkChild');
const { guardianInvitationEmail } = require('../src/utils/guardianInvitationTemplate');

function render(query) {
  const out = { headers: {} };
  const res = {
    setHeader(name, value) { out.headers[name.toLowerCase()] = value; return this; },
    status(code) { out.status = code; return this; },
    type(value) { out.type = value; return this; },
    send(body) { out.body = body; return this; },
  };
  link.linkChildPage({ query }, res, () => {});
  return out;
}

function withEnv(value, run) {
  const previous = process.env.PUBLIC_API_URL;
  if (value === undefined) delete process.env.PUBLIC_API_URL; else process.env.PUBLIC_API_URL = value;
  try { return run(); } finally {
    if (previous === undefined) delete process.env.PUBLIC_API_URL; else process.env.PUBLIC_API_URL = previous;
  }
}

test('link-child page opens the app with the encoded values and shows them for copying', () => {
  const out = render({ sid: 'STU-0042', code: 'ABCDEF123456' });
  assert.equal(out.status, 200);
  assert.equal(out.type, 'html');
  assert.ok(out.body.includes('href="achieverplus://link-child?sid=STU-0042&amp;code=ABCDEF123456"'));
  assert.ok(out.body.includes('window.location.href="achieverplus://link-child?sid=STU-0042&code=ABCDEF123456"'));
  assert.match(out.body, />STU-0042</);
  assert.match(out.body, />ABCDEF123456</);
  assert.match(out.body, /Install AchieverPlus, sign in as a parent, then go to <strong>Add child<\/strong>/);
  assert.equal(out.headers['cache-control'], 'no-store');
  assert.equal(out.headers['x-content-type-options'], 'nosniff');
  assert.equal(out.headers['referrer-policy'], 'no-referrer');
});

test('link-child page sends a strict nonce CSP and no external resources', () => {
  const out = render({ sid: 'S1', code: 'C0DE' });
  const csp = out.headers['content-security-policy'];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /base-uri 'none'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|\*/);
  const nonce = csp.match(/script-src 'nonce-([^']+)'/)[1];
  assert.ok(out.body.includes(`<script nonce="${nonce}">`));
  assert.ok(out.body.includes(`<style nonce="${nonce}">`));
  assert.doesNotMatch(out.body, /<script[^>]*src=|<link |https?:\/\//);
  assert.notEqual(render({ sid: 'S1', code: 'C0DE' }).headers['content-security-policy'], csp);
});

for (const [name, query] of [
  ['script injection in sid', { sid: '<script>alert(1)</script>', code: 'ABC123' }],
  ['quote injection in code', { sid: 'S1', code: 'ABC"onload="x' }],
  ['scheme injection', { sid: 'javascript:alert(1)', code: 'ABC123' }],
  ['missing code', { sid: 'S1' }],
  ['missing sid', { code: 'ABC123' }],
  ['repeated sid', { sid: ['S1', 'S2'], code: 'ABC123' }],
  ['overlong code', { sid: 'S1', code: 'A'.repeat(33) }],
  ['overlong sid', { sid: 'S'.repeat(65), code: 'ABC123' }],
  ['code with dash', { sid: 'S1', code: 'ABC-123' }],
]) {
  test(`link-child page rejects ${name} without echoing input`, () => {
    const out = render(query);
    assert.equal(out.status, 400);
    // The random CSP nonce can contain any base64 text (e.g. "S2"); ignore it.
    const body = out.body.replace(/nonce="[^"]*"/g, 'nonce=""');
    assert.doesNotMatch(body, /achieverplus:\/\/|<script|alert|onload|S2|AAAA/);
    assert.match(out.body, /Add child/);
    assert.match(out.headers['content-security-policy'], /default-src 'none'/);
  });
}

test('validators accept school IDs and invitation codes only', () => {
  for (const id of ['student-1', 'STU_0042', 'a.b@c+d', '12345']) assert.equal(link.isValidLinkStudentId(id), true, id);
  for (const id of ['', 'has space', 'a/b', 'a?b', 'a&b', 'a<b', 'x'.repeat(65), 42, null]) assert.equal(link.isValidLinkStudentId(id), false, String(id));
  for (const code of ['ABCDEF123456', 'abc123']) assert.equal(link.isValidLinkCode(code), true, code);
  for (const code of ['', 'ABC 123', 'ABC-123', 'A'.repeat(33), undefined]) assert.equal(link.isValidLinkCode(code), false, String(code));
});

test('public API URL defaults to the production API and honours PUBLIC_API_URL', () => {
  withEnv(undefined, () => assert.equal(link.linkChildWebUrl('S+1', 'ABC'), 'https://api.classpulse.info/link-child?sid=S%2B1&code=ABC'));
  withEnv('https://staging.example.test/', () => assert.equal(link.publicApiUrl(), 'https://staging.example.test'));
  assert.equal(link.linkChildWebUrl('bad id', 'ABC'), null);
});

const invitation = (studentId, code = 'ABCDEF123456') => guardianInvitationEmail({
  studentName: 'Child', studentId, code, expiresAt: new Date('2027-01-01T00:00:00Z'),
});

test('invitation email has an Open in AchieverPlus button with the encoded HTTPS link and keeps manual steps', () => {
  withEnv(undefined, () => {
    const { html, text } = invitation('student+1');
    const url = 'https://api.classpulse.info/link-child?sid=student%2B1&code=ABCDEF123456';
    assert.ok(html.includes(`href="${url.replace('&', '&amp;')}"`));
    assert.match(html, />Open in AchieverPlus<\/a>/);
    assert.ok(text.includes(`Open in AchieverPlus`));
    assert.ok(text.includes(url));
    assert.doesNotMatch(html, /achieverplus:\/\//);
    assert.match(html, /How to link your child/);
    assert.match(html, /<strong>Link Student<\/strong>/);
    assert.ok(text.includes('Invitation Code:\nABCDEF123456'));
  });
});

test('invitation email omits the button when the Student ID cannot be carried in a link', () => {
  const { html, text } = invitation('id with spaces');
  assert.doesNotMatch(html, /Open in AchieverPlus|link-child/);
  assert.doesNotMatch(text, /link-child/);
  assert.match(html, /How to link your child/);
});
