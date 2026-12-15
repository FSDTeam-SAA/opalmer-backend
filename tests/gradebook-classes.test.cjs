const { test } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node/register/transpile-only');
const { parsePeriod, byPeriod } = require('../src/controllers/class.controller');
const { parseTeacherScore } = require('../src/controllers/submission.controller');

test('class period is optional, clearable and limited to 1-12', () => {
  assert.equal(parsePeriod(undefined), undefined);
  assert.equal(parsePeriod(null), null);
  assert.equal(parsePeriod(''), null);
  assert.equal(parsePeriod('3'), 3);
  assert.equal(parsePeriod(12), 12);
  assert.throws(() => parsePeriod(0), /1 to 12/);
  assert.throws(() => parsePeriod(13), /1 to 12/);
  assert.throws(() => parsePeriod(2.5), /1 to 12/);
  assert.throws(() => parsePeriod('first'), /1 to 12/);
});

test('a teacher sees classes in day order: by period, then oldest, no period last', () => {
  const classes = [
    { subject: 'No period, newer', created_at: '2026-03-01' },
    { subject: 'P3', period: 3, created_at: '2026-01-01' },
    { subject: 'No period, older', created_at: '2026-02-01' },
    { subject: 'P1', period: 1, created_at: '2026-05-01' },
  ];
  assert.deepEqual(classes.sort(byPeriod).map((c) => c.subject), ['P1', 'P3', 'No period, older', 'No period, newer']);
});

test('a teacher score must be a number within the assignment points', () => {
  assert.equal(parseTeacherScore(45, 50), 45);
  assert.equal(parseTeacherScore('0', 50), 0);
  assert.equal(parseTeacherScore(' 9.5 ', 10), 9.5);
  assert.equal(parseTeacherScore(100, undefined), 100);
  assert.throws(() => parseTeacherScore(undefined, 50), /Enter a score/);
  assert.throws(() => parseTeacherScore('', 50), /Enter a score/);
  assert.throws(() => parseTeacherScore('abc', 50), /Enter a score/);
  assert.throws(() => parseTeacherScore(51, 50), /between 0 and 50/);
  assert.throws(() => parseTeacherScore(-1, 50), /between 0 and 50/);
});
