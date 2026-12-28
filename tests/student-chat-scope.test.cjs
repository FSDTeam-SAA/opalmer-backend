// Client: "students should only be able to message their own teachers".
// Room creation enforces it; the student contacts list only offers them.
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node/register/transpile-only');
const { User } = require('../src/models/user.model');
const { Room } = require('../src/models/room.model');
const { Class } = require('../src/models/class.model');
const { StuAssignToClass } = require('../src/models/stuAssignToClass.model');
const { ParentsChild } = require('../src/models/parentsChild.model');
const { createRoom } = require('../src/controllers/room.controller');
const { getContacts } = require('../src/controllers/user.controller');

const ids = {
  school: '507f1f77bcf86cd799439b01',
  student: '507f1f77bcf86cd799439b02',
  ownTeacher: '507f1f77bcf86cd799439b03',
  otherTeacher: '507f1f77bcf86cd799439b04',
  classmate: '507f1f77bcf86cd799439b05',
  parent: '507f1f77bcf86cd799439b06',
  administrator: '507f1f77bcf86cd799439b07',
  ownClass: '507f1f77bcf86cd799439b08',
  room: '507f1f77bcf86cd799439b09',
};
const row = (id, type, role = 'user') => ({ _id: id, type, role, isActive: true, state: 'active', schoolId: ids.school, username: id.slice(-3) });
const users = {
  [ids.student]: row(ids.student, 'student'),
  [ids.ownTeacher]: row(ids.ownTeacher, 'teacher'),
  [ids.otherTeacher]: row(ids.otherTeacher, 'teacher'),
  [ids.classmate]: row(ids.classmate, 'student'),
  [ids.parent]: row(ids.parent, 'parent'),
  [ids.administrator]: row(ids.administrator, 'teacher', 'administrator'),
};
const enrollments = [
  { studentId: ids.student, classId: ids.ownClass },
  { studentId: ids.classmate, classId: ids.ownClass },
];
const classes = [{ _id: ids.ownClass, teacherId: ids.ownTeacher, subject: 'Math' }];
const chain = rows => ({
  select() { return this; }, limit() { return this; }, sort() { return this; }, populate() { return this; },
  distinct: async field => rows.map(r => r[field]),
  then(resolve, reject) { return Promise.resolve(rows).then(resolve, reject); },
});
const matchIn = (value, cond) => cond && typeof cond === 'object' && '$in' in cond
  ? cond.$in.map(String).includes(String(value)) : cond === undefined || String(cond) === String(value);

async function withChatStubs(fn) {
  const saved = [User.find, User.findById, Room.find, Room.create, Room.findById, Class.find, StuAssignToClass.find, StuAssignToClass.exists, ParentsChild.exists, ParentsChild.find];
  const createdRooms = [];
  User.find = query => {
    if (query._id?.$in && !query.$or) return chain(query._id.$in.map(id => users[String(id)]).filter(Boolean));
    const rows = Object.values(users).filter(u => String(u._id) !== String(query._id?.$ne) &&
      (!query.$or || query.$or.some(cond => matchIn(u._id, cond._id) && (!cond.type || cond.type === u.type) && (!cond.role || cond.role === u.role))));
    return chain(rows);
  };
  User.findById = id => { const user = users[String(id)] ?? null; const p = Promise.resolve(user); p.select = async () => user; return p; };
  Room.find = async () => [];
  Room.create = async doc => { createdRooms.push(doc); return { ...doc, _id: ids.room }; };
  Room.findById = () => ({ populate: async () => ({ _id: ids.room }) });
  Class.find = query => chain(classes.filter(c => matchIn(c._id, query._id) && matchIn(c.teacherId, query.teacherId)));
  StuAssignToClass.find = query => chain(enrollments.filter(e => matchIn(e.studentId, query.studentId) && matchIn(e.classId, query.classId)));
  StuAssignToClass.exists = async query => enrollments.find(e => matchIn(e.studentId, query.studentId) && matchIn(e.classId, query.classId)) ?? null;
  ParentsChild.exists = async query => (String(query.parentId) === ids.parent && String(query.childId) === ids.student ? { _id: 'link' } : null);
  ParentsChild.find = () => chain([]);
  try { await fn(createdRooms); } finally {
    [User.find, User.findById, Room.find, Room.create, Room.findById, Class.find, StuAssignToClass.find, StuAssignToClass.exists, ParentsChild.exists, ParentsChild.find] = saved;
  }
}

function invoke(handler, req) {
  return new Promise(resolve => {
    const res = { status(code) { this.code = code; return this; }, json(body) { resolve({ status: this.code ?? 200, body }); return this; } };
    handler({ body: {}, query: {}, params: {}, headers: {}, ...req }, res, error => resolve({ error }));
  });
}
const startChat = (actorId, peerId) => invoke(createRoom, { user: users[actorId], body: { participants: [peerId], type: 'direct' } });

test('a student can start a direct room with a teacher of their own class', async () => {
  await withChatStubs(async created => {
    const result = await startChat(ids.student, ids.ownTeacher);
    assert.equal(result.error, undefined);
    assert.equal(result.status, 201);
    assert.equal(created.length, 1);
  });
});

test('a student cannot start rooms with other teachers, classmates, parents or administrators', async () => {
  await withChatStubs(async created => {
    for (const peer of [ids.otherTeacher, ids.classmate, ids.parent, ids.administrator]) {
      const result = await startChat(ids.student, peer);
      assert.equal(result.error?.statusCode, 403, users[peer].type + '/' + users[peer].role);
    }
    const group = await invoke(createRoom, { user: users[ids.student], body: { participants: [ids.ownTeacher, ids.classmate], type: 'group' } });
    assert.equal(group.error?.statusCode, 403);
    assert.equal(created.length, 0);
  });
});

test('teachers can still open a room with their own student (student replies through membership)', async () => {
  await withChatStubs(async created => {
    const result = await startChat(ids.ownTeacher, ids.student);
    assert.equal(result.status, 201);
    assert.equal(created.length, 1);
  });
});

test('student contacts list only their own teachers, labelled with the subject (chat and call mode)', async () => {
  await withChatStubs(async () => {
    for (const query of [{}, { mode: 'call' }]) {
      const result = await invoke(getContacts, { user: users[ids.student], query });
      assert.equal(result.error, undefined);
      const contacts = result.body.data;
      assert.deepEqual(contacts.map(c => String(c.id)), [ids.ownTeacher], JSON.stringify(query));
      assert.equal(contacts[0].subtitle, 'Teacher · Math');
    }
  });
});
