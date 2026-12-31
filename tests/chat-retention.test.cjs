// Client: "I hope we can see past messages even if a participant deletes" and
// "parents should not see child's chat with teacher, only admin can see such".
// Participants get placeholders for deleted messages; the database keeps the
// text, files and edit history; Admin/administrators read them via the
// read-only /chat-monitor API (administrators only within their school).
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node/register/transpile-only');
const config = require('../src/config/config').default;
const { Message } = require('../src/models/message.model');
const { Room } = require('../src/models/room.model');
const { User } = require('../src/models/user.model');
const media = require('../src/services/mediaCleanup.service');
const { updateMessage, deleteMessage, getMessagesByRoom } = require('../src/controllers/message.controllers');
const { getRoomsByUserId } = require('../src/controllers/room.controller');
const monitor = require('../src/controllers/chatMonitor.controller');
const monitorRouter = require('../src/routes/chatMonitor.routes').default;

const ids = {
  teacher: '507f1f77bcf86cd799439c01',
  parent: '507f1f77bcf86cd799439c02',
  message: '507f1f77bcf86cd799439c03',
  room: '507f1f77bcf86cd799439c04',
  school: '507f1f77bcf86cd799439c05',
  otherSchool: '507f1f77bcf86cd799439c06',
  administrator: '507f1f77bcf86cd799439c07',
  admin: '507f1f77bcf86cd799439c08',
  outsider: '507f1f77bcf86cd799439c09',
};
const cloud = config.cloudinary.cloudName || 'test-media-cloud';
const fileUrl = `https://res.cloudinary.com/${cloud}/image/upload/v1/chat/photo.jpg`;
const attachment = { filename: 'photo.jpg', url: fileUrl, public_id: 'chat/photo' };

function invoke(handler, req) {
  return new Promise(resolve => {
    const res = { status(code) { this.code = code; return this; }, json(body) { resolve({ status: this.code ?? 200, body }); return this; } };
    handler({ body: {}, query: {}, params: {}, headers: {}, ...req }, res, error => resolve({ error }));
  });
}
function stub(pairs, fn) {
  const saved = pairs.map(([obj, key]) => [obj, key, obj[key]]);
  for (const [obj, key, value] of pairs) obj[key] = value;
  return Promise.resolve().then(fn).finally(() => { for (const [obj, key, value] of saved) obj[key] = value; });
}
const chain = (rows, calls = []) => {
  const query = {
    then(resolve, reject) { return Promise.resolve(rows).then(resolve, reject); },
  };
  for (const name of ['select', 'sort', 'skip', 'limit', 'populate', 'lean', 'session']) {
    query[name] = (...args) => { calls.push([name, ...args]); return query; };
  }
  query.distinct = async field => rows.map(row => row[field]);
  return query;
};
const ownMessage = (extra = {}) => ({ _id: ids.message, roomId: ids.room, userId: ids.teacher, message: 'Old text', file: [], isDeleted: false, ...extra });

test('editing pushes the previous text into the admin-only history, clears translations and keeps the room preview in step', async () => {
  let update, filter, roomUpdate;
  await stub([
    [Message, 'findById', async () => ownMessage()],
    [Message, 'findOneAndUpdate', async (f, u) => { filter = f; update = u; return { ...ownMessage(), message: 'New text', isEdited: true, editHistory: [{ message: 'Old text' }] }; }],
    [Room, 'updateOne', async (f, u) => { roomUpdate = [f, u]; }],
  ], async () => {
    const result = await invoke(updateMessage, { user: { _id: ids.teacher }, params: { messageId: ids.message }, body: { message: '  New text  ' } });
    assert.equal(result.status, 200);
    assert.deepEqual(filter, { _id: ids.message, isDeleted: { $ne: true } });
    assert.deepEqual(update.$set, { message: 'New text', isEdited: true });
    assert.equal(update.$push.editHistory.message, 'Old text');
    assert.ok(update.$push.editHistory.editedAt instanceof Date);
    assert.deepEqual(update.$unset, { translations: 1, detectedLanguage: 1, originalText: 1 });
    assert.deepEqual(roomUpdate, [{ _id: ids.room, lastMessageId: ids.message }, { $set: { lastMessage: 'New text' } }]);
    assert.equal(result.body.data.message, 'New text');
    assert.equal(result.body.data.editHistory, undefined, 'history never goes to participants');
  });
});

test('edits are validated: owner only, not deleted, text required unless files, at most 5000 characters', async () => {
  let writes = 0;
  let current = ownMessage();
  await stub([
    [Message, 'findById', async () => current],
    [Message, 'findOneAndUpdate', async () => { writes++; return current; }],
    [Room, 'updateOne', async () => {}],
  ], async () => {
    const edit = (body, user = ids.teacher) => invoke(updateMessage, { user: { _id: user }, params: { messageId: ids.message }, body });
    assert.equal((await edit({ message: 'x' }, ids.parent)).error.statusCode, 403);
    assert.equal((await edit({ message: '   ' })).error.statusCode, 400);
    assert.equal((await edit({ message: 42 })).error.statusCode, 400);
    assert.equal((await edit({ message: 'a'.repeat(5001) })).error.statusCode, 400);
    assert.equal((await edit({ message: 'Old text' })).status, 200, 'unchanged text is a no-op');
    assert.equal((await invoke(updateMessage, { user: { _id: ids.teacher }, params: { messageId: 'bad' }, body: { message: 'x' } })).error.statusCode, 400);
    current = ownMessage({ isDeleted: true });
    assert.match((await edit({ message: 'Changed' })).error.message, /deleted message cannot be edited/);
    assert.equal(writes, 0);
    current = ownMessage({ file: [attachment] });
    assert.equal((await edit({ message: '' })).status, 200, 'caption may be cleared when a file remains');
    assert.equal(writes, 1);
  });
});

test('deleting is a soft delete: text and files stay in the database, participants get a placeholder', async () => {
  let update, roomUpdate, writes = 0;
  const stored = ownMessage({ message: 'Private note', file: [attachment] });
  await stub([
    [Message, 'findById', async () => stored],
    [Message, 'findOneAndUpdate', async (_f, u) => { writes++; update = u; return { ...stored, isDeleted: true, deletedAt: u.$set.deletedAt }; }],
    [Room, 'updateOne', async (f, u) => { roomUpdate = [f, u]; }],
  ], async () => {
    const result = await invoke(deleteMessage, { user: { _id: ids.teacher }, params: { messageId: ids.message } });
    assert.equal(result.status, 200);
    assert.deepEqual(Object.keys(update.$set).sort(), ['deletedAt', 'isDeleted']);
    assert.equal(update.file, undefined);
    assert.equal(update.message, undefined);
    assert.deepEqual(roomUpdate, [{ _id: ids.room, lastMessageId: ids.message }, { $set: { lastMessage: 'Message deleted' } }]);
    assert.equal(result.body.data.isDeleted, true);
    assert.equal(result.body.data.message, '');
    assert.deepEqual(result.body.data.file, []);

    stored.isDeleted = true;
    const again = await invoke(deleteMessage, { user: { _id: ids.teacher }, params: { messageId: ids.message } });
    assert.equal(again.status, 200, 'deleting twice is harmless');
    assert.equal(writes, 1);
    assert.equal(again.body.data.message, '');
    const other = await invoke(deleteMessage, { user: { _id: ids.parent }, params: { messageId: ids.message } });
    assert.equal(other.error.statusCode, 403);
  });
});

test('participants never receive deleted content, edit history or translations in history or room previews', async () => {
  const rows = [
    { _id: '1', roomId: ids.room, message: 'Secret', file: [attachment], isDeleted: true, deletedAt: new Date(), editHistory: [{ message: 'older' }] },
    { _id: '2', roomId: ids.room, message: 'Hello', file: [], isDeleted: false, translations: { es: 'Hola' } },
  ];
  const calls = [];
  await stub([
    [Room, 'findById', async () => ({ participants: [{ userId: ids.parent }] })],
    [Message, 'find', () => chain(rows, calls)],
    [Message, 'countDocuments', async () => 2],
    [Room, 'find', () => chain([{ _id: ids.room, lastMessage: 'Secret', lastMessageId: rows[0] }])],
  ], async () => {
    const result = await invoke(getMessagesByRoom, { user: { _id: ids.parent }, params: { roomId: ids.room } });
    const [deleted, kept] = result.body.data;
    assert.equal(deleted.isDeleted, true);
    assert.equal(deleted.message, '');
    assert.deepEqual(deleted.file, []);
    assert.equal(deleted.editHistory, undefined);
    assert.equal(kept.message, 'Hello');
    assert.equal(kept.translations, undefined);
    assert.ok(!calls.some(([name, arg]) => name === 'select' && /editHistory|translations/.test(String(arg))));

    const rooms = await invoke(getRoomsByUserId, { user: { _id: ids.parent } });
    assert.equal(rooms.body.data[0].lastMessage, 'Message deleted');
    assert.equal(rooms.body.data[0].lastMessageId.message, '');
    assert.deepEqual(rooms.body.data[0].lastMessageId.file, []);
  });
});

test('media cleanup keeps files of soft-deleted messages and still frees them on a real delete', async () => {
  const originalCloud = config.cloudinary.cloudName;
  config.cloudinary.cloudName = cloud;
  const queued = [];
  const hooks = Message.schema.s.hooks;
  const run = (operation, query) => new Promise((resolve, reject) => hooks.execPre(operation, query, err => err ? reject(err) : resolve()));
  try {
    await stub([
      [media, 'queueMediaCleanup', async assets => { queued.push(...assets); return []; }],
      [media, 'processMediaCleanup', async () => {}],
      [Message, 'find', () => chain([{ file: [attachment], isDeleted: true }])],
    ], async () => {
      await run('findOneAndUpdate', Message.findOneAndUpdate({ _id: ids.message }, { $set: { isDeleted: true, deletedAt: new Date() } }));
      assert.equal(queued.length, 0, 'a soft delete never stages a file for destruction');
      await run('findOneAndDelete', Message.findOneAndDelete({ _id: ids.message }));
      assert.equal(queued.length, 1, 'a hard delete of a soft-deleted message still frees its file');
      assert.equal(queued[0].publicId, 'chat/photo');
    });
    assert.equal(media.recordAssets({ isDeleted: true, file: [attachment] }, ['file']).length, 1);
    let messageFilter;
    const models = Object.keys(media.mediaFields).map(name => require('mongoose').models[name]).filter(Boolean);
    await stub(models.map(model => [model, 'exists', async filter => {
      if (model === Message) messageFilter = filter;
      return null;
    }]), async () => {
      await media.assetIsReferenced(media.cloudAsset(fileUrl));
    });
    assert.ok(messageFilter, 'messages are checked for references');
    assert.equal(messageFilter.isDeleted, undefined, 'deleted messages still count as referencing their files');
  } finally { config.cloudinary.cloudName = originalCloud; }
});

test('chat monitor routes refuse teachers, parents and students', async () => {
  for (const user of [
    { _id: ids.teacher, role: 'user', type: 'teacher' },
    { _id: ids.parent, role: 'user', type: 'parent' },
    { _id: ids.outsider, role: 'user', type: 'student' },
  ]) {
    for (const url of ['/rooms', `/rooms/${ids.room}/messages`]) {
      const error = await new Promise(resolve => monitorRouter({ method: 'GET', url, user, headers: {}, query: {}, params: {} }, { setHeader() {}, getHeader() {} }, resolve));
      assert.equal(error?.statusCode, 403, `${user.type} ${url}`);
    }
  }
  const verbs = monitorRouter.stack.filter(layer => layer.route).flatMap(layer => Object.keys(layer.route.methods));
  assert.deepEqual([...new Set(verbs)], ['get'], 'monitoring is read-only');
});

const schoolUser = (id, type, role = 'user', schoolId = ids.school) => ({ _id: id, username: `user-${id.slice(-2)}`, type, role, schoolId });
const users = {
  [ids.teacher]: schoolUser(ids.teacher, 'teacher'),
  [ids.parent]: schoolUser(ids.parent, 'parent'),
  [ids.admin]: schoolUser(ids.admin, undefined, 'admin', null),
  [ids.outsider]: schoolUser(ids.outsider, 'teacher', 'user', ids.otherSchool),
};
const administrator = { _id: ids.administrator, role: 'administrator', schoolId: ids.school };
const admin = { _id: ids.admin, role: 'admin', schoolId: null };

test('administrators only see conversations whose participants are all in their school (or platform Admin)', async () => {
  const P = list => list.map(id => users[id]);
  assert.equal(monitor.participantsInScope(administrator, P([ids.teacher, ids.parent])), true);
  assert.equal(monitor.participantsInScope(administrator, P([ids.admin, ids.parent])), true);
  assert.equal(monitor.participantsInScope(administrator, P([ids.teacher, ids.outsider])), false);
  assert.equal(monitor.participantsInScope(administrator, P([ids.admin])), false, 'Admin-only rooms are not school rooms');
  assert.equal(monitor.participantsInScope(administrator, P([ids.teacher]), 2), false, 'a missing account is out of scope');
  assert.equal(monitor.participantsInScope(admin, P([ids.teacher, ids.outsider])), true);
  assert.throws(() => monitor.participantsInScope({ role: 'administrator' }, P([ids.teacher])), /limited/);

  const queries = [];
  await stub([[User, 'find', query => { queries.push(query); return chain(query.role ? [{ _id: ids.admin }] : [{ _id: ids.teacher }, { _id: ids.parent }]); }]], async () => {
    const filter = await monitor.monitorRoomFilter(administrator);
    assert.deepEqual(filter['participants.userId'].$in, [ids.teacher, ids.parent]);
    assert.deepEqual(filter.participants.$not.$elemMatch.userId.$nin, [ids.teacher, ids.parent, ids.admin]);
    assert.equal(String(queries[0].schoolId), ids.school);
    assert.deepEqual(await monitor.monitorRoomFilter(admin), {});
  });
});

test('monitor history returns deleted originals, files and edit history; out-of-scope rooms are 404', async () => {
  let participants = [ids.teacher, ids.parent];
  const calls = [];
  const deletedAt = new Date('2026-12-01T10:00:00Z');
  const rows = [
    { _id: 'm2', roomId: ids.room, userId: users[ids.teacher], message: 'Deleted words', file: [attachment], isDeleted: true, deletedAt, isEdited: false, editHistory: [] },
    { _id: 'm1', roomId: ids.room, userId: users[ids.parent], message: 'Final', file: [], isDeleted: false, isEdited: true, editHistory: [{ message: 'First draft', editedAt: deletedAt }] },
  ];
  let wrote = false;
  await stub([
    [Room, 'findById', () => chain({ _id: ids.room, type: 'direct', lastMessage: 'Message deleted', participants: participants.map(id => ({ userId: users[id] ?? null })) })],
    [Message, 'find', () => chain(rows, calls)],
    [Message, 'aggregate', async () => [{ _id: ids.room, total: 2, deleted: 1, edited: 1 }]],
    [Message, 'updateMany', async () => { wrote = true; }],
    [Message, 'updateOne', async () => { wrote = true; }],
  ], async () => {
    const read = actor => invoke(monitor.getMonitoredMessages, { user: actor, params: { id: ids.room } });
    const result = await read(administrator);
    assert.equal(result.status, 200);
    const [deleted, edited] = result.body.data.messages;
    assert.equal(deleted.message, 'Deleted words');
    assert.equal(deleted.isDeleted, true);
    assert.equal(deleted.file[0].url, fileUrl);
    assert.equal(new Date(deleted.deletedAt).toISOString(), deletedAt.toISOString());
    assert.equal(deleted.sender.name, users[ids.teacher].username);
    assert.deepEqual(edited.editHistory.map(entry => entry.message), ['First draft']);
    assert.equal(result.body.data.room.deletedCount, 1);
    assert.equal(result.body.data.room.participants.length, 2);
    assert.equal(result.body.meta.total, 2);
    assert.ok(calls.some(([name, arg]) => name === 'select' && arg === '+editHistory'));
    assert.equal(wrote, false, 'reading never marks messages read');

    participants = [ids.teacher, ids.outsider];
    assert.equal((await read(administrator)).error.statusCode, 404);
    assert.equal((await read(admin)).status, 200, 'Admin sees every school');
    participants = [ids.teacher, 'missing-user'];
    assert.equal((await read(administrator)).error.statusCode, 404);
    assert.equal((await invoke(monitor.getMonitoredMessages, { user: admin, params: { id: 'nope' } })).error.statusCode, 400);
  });
});

test('monitor room list applies school scope, search and type filters and reports counts', async () => {
  let roomFilter;
  await stub([
    [User, 'find', query => chain(query.$or ? [{ _id: ids.parent }] : query.role ? [{ _id: ids.admin }] : [{ _id: ids.teacher }, { _id: ids.parent }])],
    [Room, 'find', filter => { roomFilter = filter; return chain([{ _id: ids.room, type: 'direct', lastMessage: 'Hi', lastMessageAt: new Date(), participants: [{ userId: users[ids.teacher] }, { userId: users[ids.parent] }] }]); }],
    [Room, 'countDocuments', async () => 1],
    [Message, 'aggregate', async () => [{ _id: ids.room, total: 5, deleted: 2, edited: 1 }]],
  ], async () => {
    const result = await invoke(monitor.listMonitoredRooms, { user: administrator, query: { q: 'pat(', type: 'direct', page: '1', limit: '500' } });
    assert.equal(result.status, 200);
    assert.equal(roomFilter.$and.length, 3);
    assert.ok(roomFilter.$and[0].participants.$not, 'school scope is always applied');
    assert.deepEqual(roomFilter.$and[1], { type: 'direct' });
    assert.deepEqual(roomFilter.$and[2].$or[0]['participants.userId'].$in, [ids.parent]);
    assert.equal(result.body.meta.limit, 100, 'page size is capped');
    const [room] = result.body.data;
    assert.equal(room.messageCount, 5);
    assert.equal(room.deletedCount, 2);
    assert.equal(room.participants[1].type, 'parent');
    assert.equal((await invoke(monitor.listMonitoredRooms, { user: administrator, query: { type: 'bogus' } })).error.statusCode, 400);
  });
});
