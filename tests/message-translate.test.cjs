// Client (Dec 27): "if I type in English they can read in their own languages".
// Chat messages from others are translated into the reader's chosen language.
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node/register/transpile-only');
const { Message } = require('../src/models/message.model');
const { Room } = require('../src/models/room.model');
const { openai } = require('../src/config/openai.config');
const { translateMessages } = require('../src/controllers/messageTranslation.controller');
const { translateTexts, parseTranslations } = require('../src/services/translation.service');

const ids = {
  me: '507f1f77bcf86cd799439101', teacher: '507f1f77bcf86cd799439102',
  room: '507f1f77bcf86cd799439103', otherRoom: '507f1f77bcf86cd799439104',
  m1: '507f1f77bcf86cd799439111', m2: '507f1f77bcf86cd799439112',
  m3: '507f1f77bcf86cd799439113', m4: '507f1f77bcf86cd799439114',
  m5: '507f1f77bcf86cd799439115', m6: '507f1f77bcf86cd799439116',
};
const me = { _id: ids.me, type: 'parent', role: 'user', language: 'es' };
const room = { _id: ids.room, participants: [{ userId: ids.me }, { userId: ids.teacher }] };
const strangerRoom = { _id: ids.otherRoom, participants: [{ userId: ids.teacher }] };

async function withPatches(fn) {
  const restores = [];
  const set = (object, key, value) => {
    const original = object[key]; object[key] = value; restores.push(() => { object[key] = original; });
  };
  const previousKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-key';
  try { await fn(set); }
  finally {
    restores.reverse().forEach(restore => restore());
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previousKey;
  }
}
async function invoke(body, user = me) {
  let error, payload, status = 200;
  const res = { status(value) { status = value; return this; }, json(value) { payload = value; return this; } };
  await translateMessages({ body, user, params: {}, query: {}, headers: {} }, res, value => { error = value; });
  return { error, body: payload, status };
}
function stubMessages(set, rows, capture = {}) {
  set(Message, 'find', filter => {
    capture.filter = filter;
    return { select(arg) { capture.select = arg; return this; }, lean: async () => rows };
  });
  const updates = [];
  set(Message, 'updateOne', async (filter, update) => { updates.push({ filter, update }); return { modifiedCount: 1 }; });
  set(Room, 'findById', async id => ({ [ids.room]: room, [ids.otherRoom]: strangerRoom })[String(id)] ?? null);
  return updates;
}
function stubOpenAI(set, reply) {
  const calls = [];
  set(openai.chat.completions, 'create', async request => {
    calls.push(request);
    const texts = JSON.parse(request.messages[1].content.split('Messages:\n')[1]);
    const translations = typeof reply === 'function' ? reply(texts) : reply;
    return { choices: [{ message: { content: JSON.stringify({ translations }) } }] };
  });
  return calls;
}
const msg = (id, extra = {}) => ({ _id: id, roomId: ids.room, userId: ids.teacher, message: `text ${id.slice(-2)}`, isDeleted: false, ...extra });

test('translates other people\'s messages in one call, caches them, and skips own/deleted/empty', async () => {
  await withPatches(async set => {
    const capture = {};
    const updates = stubMessages(set, [
      msg(ids.m1),
      msg(ids.m2, { userId: ids.me }),
      msg(ids.m3, { isDeleted: true }),
      msg(ids.m4, { message: '   ' }),
      msg(ids.m5, { translations: { es: 'cached es' } }),
      msg(ids.m6),
    ], capture);
    const calls = stubOpenAI(set, texts => texts.map(text => `ES:${text}`));
    const result = await invoke({ messageIds: [ids.m1, ids.m2, ids.m3, ids.m4, ids.m5, ids.m6] });
    assert.equal(result.error, undefined);
    assert.equal(result.body.data.lang, 'es', 'defaults to the reader\'s saved language');
    assert.deepEqual(result.body.data.items, [
      { messageId: ids.m1, text: 'ES:text 11' },
      { messageId: ids.m5, text: 'cached es' },
      { messageId: ids.m6, text: 'ES:text 16' },
    ]);
    assert.match(capture.select, /\+translations/);
    assert.equal(calls.length, 1, 'one OpenAI call per batch');
    assert.deepEqual(JSON.parse(calls[0].messages[1].content.split('Messages:\n')[1]), ['text 11', 'text 16']);
    assert.equal(calls[0].response_format.type, 'json_schema');
    assert.match(calls[0].messages[1].content, /Spanish/);
    assert.deepEqual(updates.map(u => u.update), [
      { $set: { 'translations.es': 'ES:text 11' } },
      { $set: { 'translations.es': 'ES:text 16' } },
    ]);
    assert.equal(updates[0].filter.message, 'text 11', 'cache write is skipped if the text was edited meanwhile');
  });
});

test('a full cache hit does not call OpenAI; an explicit lang overrides the profile (including en)', async () => {
  await withPatches(async set => {
    stubMessages(set, [msg(ids.m1, { translations: new Map([['es', 'hola'], ['en', 'hello']]) })]);
    const calls = stubOpenAI(set, () => { throw new Error('should not be called'); });
    let result = await invoke({ messageIds: [ids.m1] });
    assert.deepEqual(result.body.data.items, [{ messageId: ids.m1, text: 'hola' }]);
    result = await invoke({ messageIds: [ids.m1], lang: 'en' });
    assert.deepEqual(result.body.data, { lang: 'en', items: [{ messageId: ids.m1, text: 'hello' }] });
    assert.equal(calls.length, 0);
  });
});

test('messages from a room the reader is not in are rejected before any translation', async () => {
  await withPatches(async set => {
    const updates = stubMessages(set, [msg(ids.m1), msg(ids.m2, { roomId: ids.otherRoom })]);
    const calls = stubOpenAI(set, texts => texts);
    const result = await invoke({ messageIds: [ids.m1, ids.m2] });
    assert.equal(result.error?.statusCode, 403);
    assert.equal(calls.length, 0);
    assert.equal(updates.length, 0);
  });
});

test('validates lang and messageIds', async () => {
  await withPatches(async set => {
    stubMessages(set, [msg(ids.m1)]);
    const calls = stubOpenAI(set, texts => texts);
    for (const body of [
      { messageIds: [ids.m1], lang: 'xx' },
      { messageIds: [ids.m1], lang: 5 },
      { messageIds: [] },
      { messageIds: 'nope' },
      { messageIds: ['not-an-id'] },
      { messageIds: Array.from({ length: 21 }, () => ids.m1) },
    ]) {
      const result = await invoke(body);
      assert.equal(result.error?.statusCode, 400, JSON.stringify(body));
    }
    assert.equal(calls.length, 0);
  });
});

test('503 when no OpenAI key is configured, and nothing is cached', async () => {
  await withPatches(async set => {
    const updates = stubMessages(set, [msg(ids.m1)]);
    const calls = stubOpenAI(set, texts => texts);
    delete process.env.OPENAI_API_KEY;
    const result = await invoke({ messageIds: [ids.m1] });
    assert.equal(result.error?.statusCode, 503);
    assert.equal(result.error?.message, 'Translation is not available right now');
    assert.equal(calls.length, 0);
    assert.equal(updates.length, 0);
  });
});

test('a reply with the wrong number of strings is an error and is not cached', async () => {
  await withPatches(async set => {
    const updates = stubMessages(set, [msg(ids.m1), msg(ids.m6)]);
    stubOpenAI(set, ['only one']);
    const result = await invoke({ messageIds: [ids.m1, ids.m6] });
    assert.equal(result.error?.statusCode, 502);
    assert.equal(updates.length, 0);
  });
  assert.equal(parseTranslations('{"translations":["a","b"]}', 2).length, 2);
  assert.equal(parseTranslations('{"translations":["a"]}', 2), null);
  assert.equal(parseTranslations('{"translations":["a",3]}', 2), null);
  assert.equal(parseTranslations('not json', 1), null);
});

test('translateTexts keeps the original when the model returns an empty string and enforces limits', async () => {
  await withPatches(async set => {
    stubOpenAI(set, ['', 'Bonjour']);
    assert.deepEqual(await translateTexts(['Hi Ms. Lee 👋', 'Hello'], 'fr'), ['Hi Ms. Lee 👋', 'Bonjour']);
    await assert.rejects(translateTexts(Array(21).fill('x'), 'fr'), error => error.statusCode === 400);
    await assert.rejects(translateTexts(['x'.repeat(30_001)], 'fr'), error => error.statusCode === 400);
  });
});

test('setting translations.* does not trigger media cleanup, and /translate is not shadowed', async () => {
  const cleanup = require('../src/services/mediaCleanup.service');
  const fields = cleanup.mediaFields.Message;
  assert.ok(fields.length);
  assert.ok(!fields.some(field => 'translations.es'.startsWith(field + '.') || field.startsWith('translations')));
  const router = require('../src/routes/message.route').default;
  const paths = router.stack.filter(layer => layer.route).map(layer => `${Object.keys(layer.route.methods)[0]} ${layer.route.path}`);
  assert.ok(paths.indexOf('post /translate') >= 0);
  assert.ok(paths.indexOf('post /translate') < paths.indexOf('get /:roomId'));
});
