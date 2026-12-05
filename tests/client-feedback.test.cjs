const { test } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node/register/transpile-only');
const { BEHAVIOR_CODES, findBehaviorCode } = require('../src/constants/behaviorCodes');
const { applyBehaviorCode } = require('../src/controllers/behavior.controller');
const { parseStandards } = require('../src/controllers/homeWork.controller');
const { averageOf, averagesBy, assignmentPercentage, gradeBand } = require('../src/services/gradeAverage.service');
const { ungradedStatus } = require('../src/controllers/gradebook.controller');

test('behavior codes start with the client examples and are unique', () => {
  assert.equal(findBehaviorCode(1).label, 'Skipping class');
  assert.equal(findBehaviorCode('2').label, 'Fighting');
  assert.equal(findBehaviorCode(1000), undefined);
  assert.equal(findBehaviorCode(''), undefined);
  assert.equal(new Set(BEHAVIOR_CODES.map((item) => item.code)).size, BEHAVIOR_CODES.length);
});

test('a behavior code fills label, state and message unless the teacher wrote them', () => {
  assert.deepEqual(applyBehaviorCode({ code: '2' }), { code: 2, codeLabel: 'Fighting', state: 'negative', severity: 'urgent', message: 'Fighting' });
  const withNote = applyBehaviorCode({ code: 1, message: ' Left after lunch ', state: 'corrective' });
  assert.equal(withNote.message, 'Left after lunch');
  assert.equal(withNote.state, 'corrective');
  assert.throws(() => applyBehaviorCode({ code: 555 }), /Unknown behavior code/);
  assert.throws(() => applyBehaviorCode({ state: 'negative' }), /Choose a behavior code or write a note/);
  assert.equal(applyBehaviorCode({ message: 'Helped a classmate', state: 'positive' }).code, undefined);
  assert.deepEqual(applyBehaviorCode({ message: 'Edited' }, true), { message: 'Edited' });
});

test('pasted standards split by line or semicolon, keep commas, drop blanks and duplicates', () => {
  assert.deepEqual(parseStandards('CCSS.MATH.3.OA.A.1\r\n\nRL.3.1; Ask and answer questions, using text\nccss.math.3.oa.a.1'),
    ['CCSS.MATH.3.OA.A.1', 'RL.3.1', 'Ask and answer questions, using text']);
  assert.deepEqual(parseStandards('["A","B"," "]'), ['A', 'B']);
  assert.deepEqual(parseStandards(['X', 'X ', 'Y']), ['X', 'Y']);
  assert.deepEqual(parseStandards(undefined), []);
  assert.equal(parseStandards(Array.from({ length: 80 }, (_, i) => `S${i}`)).length, 50);
});

test('assignments and assessments average together; nothing graded is not zero', () => {
  assert.equal(assignmentPercentage(45, 50), 90);
  assert.equal(assignmentPercentage(120, 100), 100);
  assert.equal(assignmentPercentage(undefined, 100), null);
  assert.equal(assignmentPercentage(8, 0), 8);
  assert.equal(averageOf([]), null);
  assert.equal(averageOf([{ kind: 'assignment', percentage: 100 }, { kind: 'assessment', percentage: 70 }]), 85);
  const byStudent = averagesBy([
    { studentId: 'a', kind: 'assignment', percentage: 0 },
    { studentId: 'a', kind: 'assessment', percentage: 80 },
    { studentId: 'b', kind: 'assessment', percentage: 95 },
  ], (item) => item.studentId);
  assert.deepEqual(byStudent.get('a'), { percentage: 40, resultCount: 2 });
  assert.deepEqual(byStudent.get('b'), { percentage: 95, resultCount: 1 });
});

test('grade colors follow the client gradebook bands', () => {
  assert.equal(gradeBand(100), 'excellent');
  assert.equal(gradeBand(90), 'excellent');
  assert.equal(gradeBand(89), 'good');
  assert.equal(gradeBand(80), 'good');
  assert.equal(gradeBand(79), 'fair');
  assert.equal(gradeBand(70), 'fair');
  assert.equal(gradeBand(69), 'low');
  assert.equal(gradeBand(0), 'low');
  assert.equal(gradeBand(null), 'missing');
});

test('ungraded gradebook cells tell missing, pending, upcoming and not assigned apart', () => {
  const now = new Date('2026-12-05T12:00:00Z');
  const past = { kind: 'assignment', date: new Date('2026-12-01'), studentIds: [] };
  assert.equal(ungradedStatus(past, 's1', false, now), 'missing');
  assert.equal(ungradedStatus(past, 's1', true, now), 'pending');
  assert.equal(ungradedStatus({ ...past, date: new Date('2026-12-09') }, 's1', false, now), 'upcoming');
  assert.equal(ungradedStatus({ ...past, studentIds: ['s2'] }, 's1', false, now), 'not_assigned');
  assert.equal(ungradedStatus({ kind: 'assessment' }, 's1', false, now), 'missing');
});
