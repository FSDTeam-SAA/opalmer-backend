// Teacher announcement attachments: PDFs, images, Office documents, audio files
// and in-app voice notes. Database, Cloudinary and notifications are mocked.
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node/register/transpile-only');
const { protect } = require('../src/middlewares/auth.middleware');
const { User } = require('../src/models/user.model');
const { Class } = require('../src/models/class.model');
const { StuAssignToClass } = require('../src/models/stuAssignToClass.model');
const { Announcement } = require('../src/models/announcement.model');
const tools = require('../src/controllers/teacherTools.controller');
const feed = require('../src/controllers/feed.controller');
const cloud = require('../src/utils/cloudinary');
const config = require('../src/config/config').default;
const notifications = require('../src/sockets/notification.service');
const media = require('../src/services/mediaCleanup.service');
const teacherRouter = require('../src/routes/teacherTools.routes').default;
const {
  announcementFileAllowed, announcementFileKind, announcementFileLimit,
} = require('../src/middlewares/attachmentUpload.middleware');

const ids = {
  teacher: '507f1f77bcf86cd799439051', school: '507f1f77bcf86cd799439052', class: '507f1f77bcf86cd799439053',
  student: '507f1f77bcf86cd799439054', record: '507f1f77bcf86cd799439055',
};
const teacher = { _id: ids.teacher, type: 'teacher', role: 'user', schoolId: ids.school };
const MB = 1024 * 1024;

function patch(object, key, value, restores) {
  const original = object[key]; object[key] = value; restores.push(() => { object[key] = original; });
}
async function invoke(handler, req) {
  let error, body, status = 200;
  const res = { status(value) { status = value; return this; }, json(value) { body = value; return this; } };
  await handler({ query: {}, params: {}, body: {}, user: teacher, ...req }, res, value => { error = value; });
  return { error, body, status };
}
const file = (name, mimetype, size = 1000, fieldname = 'files') => ({ path: `/tmp/does-not-exist-${name}`, originalname: name, mimetype, size, fieldname });
function fixtures(restores) {
  patch(User, 'findById', () => ({ select: async () => ({ schoolId: ids.school }) }), restores);
  patch(Class, 'findById', async () => ({ _id: ids.class, teacherId: ids.teacher }), restores);
  const uploads = [];
  patch(cloud, 'uploadToCloudinary', async path => {
    const name = path.split('does-not-exist-')[1];
    uploads.push(name);
    const kind = /\.(jpe?g|png|heic|webp)$/.test(name) ? 'image' : /\.(mp3|m4a|wav|ogg|aac|opus|webm)$/.test(name) ? 'video' : 'raw';
    return { secure_url: `https://res.cloudinary.com/${config.cloudinary.cloudName || 'demo'}/${kind}/upload/v1/${name}`, public_id: `p-${name}`, ...(kind === 'video' ? { duration: 12.4 } : {}) };
  }, restores);
  const events = [];
  patch(notifications, 'notifyClass', async event => { events.push(event); }, restores);
  let saved;
  patch(Announcement, 'create', async value => { saved = { ...value, _id: ids.record, async save() {} }; return saved; }, restores);
  return { uploads, events, saved: () => saved };
}

test('announcement upload accepts PDF, images, Office documents and audio; rejects others', () => {
  for (const [name, mime, kind] of [
    ['notice.pdf', 'application/pdf', 'pdf'], ['shot.png', 'image/png', 'image'], ['photo.HEIC', 'image/heic', 'image'],
    ['plan.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'document'],
    ['deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'document'],
    ['sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'document'],
    ['song.mp3', 'audio/mpeg', 'audio'], ['voice.m4a', 'audio/mp4', 'audio'], ['voice2.m4a', 'audio/x-m4a', 'audio'],
    ['clip.aac', 'audio/aac', 'audio'], ['take.wav', 'audio/wav', 'audio'], ['memo.ogg', 'audio/ogg', 'audio'],
    ['memo.opus', 'audio/opus', 'audio'], ['web.webm', 'audio/webm', 'audio'], ['generic.mp3', 'application/octet-stream', 'audio'],
  ]) {
    assert.equal(announcementFileAllowed(file(name, mime)), true, name);
    assert.equal(announcementFileKind(file(name, mime)), kind, name);
  }
  for (const [name, mime] of [
    ['x.exe', 'application/octet-stream'], ['movie.mp4', 'video/mp4'], ['page.html', 'text/html'],
    ['v.svg', 'image/svg+xml'], ['fake.mp3', 'image/png'], ['fake.png', 'audio/mpeg'], ['w.pdf', 'text/html'],
  ]) assert.equal(announcementFileAllowed(file(name, mime)), false, name);
  assert.equal(announcementFileLimit('audio'), 25 * MB);
  assert.equal(announcementFileLimit('pdf'), 20 * MB);
  assert.equal(announcementFileLimit('image'), 20 * MB);
});

test('the announcement upload runs after protect and the teacher check', async () => {
  const route = teacherRouter.stack.map(layer => layer.route).find(r => r && r.path === '/announcements' && r.methods.post);
  assert.ok(route);
  assert.equal(route.stack[0].name, 'multerMiddleware');
  assert.equal(route.stack[1].handle, tools.createAnnouncement);
  // The router-level teacher check sits before the route; routes/index adds protect before both.
  const routeAt = teacherRouter.stack.findIndex(layer => layer.route === route);
  const roleAt = teacherRouter.stack.findIndex(layer => !layer.route && layer.name !== 'query' && layer.name !== 'expressInit');
  assert.ok(roleAt >= 0 && roleAt < routeAt);
  const index = require('fs').readFileSync(require.resolve('../src/routes/index.ts'), 'utf8');
  assert.match(index, /router\.use\(route\.path, protect, route\.route\)/);
  assert.ok(protect);
  // Parents and students are refused before multer reads the multipart body.
  for (const user of [{ _id: 'p', role: 'user', type: 'parent' }, { _id: 's', role: 'user', type: 'student' }]) {
    const error = await new Promise(resolve => teacherRouter.handle({
      method: 'POST', url: '/announcements', user,
      headers: { 'content-type': 'multipart/form-data; boundary=x', 'transfer-encoding': 'chunked' }, query: {}, params: {}, body: {},
    }, {}, resolve));
    assert.equal(error?.statusCode, 403, user.type);
  }
});

test('multipart announcement saves attachments (incl. voice note) before notifying', async () => {
  const restores = [];
  try {
    const f = fixtures(restores);
    const result = await invoke(tools.createAnnouncement, {
      body: {
        classId: ids.class, title: 'Trip', message: 'Read the attached form', notifyStudent: 'true', notifyParent: 'true',
        attachmentMeta: JSON.stringify([{ filename: 'voice-note.m4a', durationSec: 41.6 }]),
      },
      files: { files: [file('form.pdf', 'application/pdf', 2 * MB), file('map.png', 'image/png')], 'files[]': [file('voice-note.m4a', 'audio/mp4', 300000), file('song.mp3', 'audio/mpeg', 22 * MB)] },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 201);
    assert.deepEqual(f.uploads, ['form.pdf', 'map.png', 'voice-note.m4a', 'song.mp3']);
    const saved = f.saved().attachments;
    assert.deepEqual(saved.map(a => a.kind), ['pdf', 'image', 'audio', 'audio']);
    assert.equal(saved[2].durationSec, 42, 'client-reported duration wins');
    assert.equal(saved[3].durationSec, 12, 'Cloudinary duration is the fallback');
    assert.equal(saved[0].size, 2 * MB);
    assert.equal(saved[2].mimeType, 'audio/mp4');
    assert.equal(f.events.length, 1);
    assert.match(f.events[0].message, /^Trip \(with attachments\): /);
    assert.equal(result.body.data.attachments.length, 4);
    if (config.cloudinary.cloudName) assert.ok(result.body.data.attachments[0].downloadUrl, 'raw files get a signed download link');
  } finally { restores.reverse().forEach(restore => restore()); }
});

test('JSON announcements without files keep working', async () => {
  const restores = [];
  try {
    const f = fixtures(restores);
    const result = await invoke(tools.createAnnouncement, { body: { classId: ids.class, title: 'Update', message: 'No class', notifyStudent: true, notifyParent: false } });
    assert.equal(result.status, 201);
    assert.deepEqual(f.saved().attachments, []);
    assert.equal(f.events[0].message, 'Update: No class');
  } finally { restores.reverse().forEach(restore => restore()); }
});

test('oversized, too many or unsupported files are rejected before upload or save', async () => {
  const restores = [];
  try {
    const f = fixtures(restores);
    const cases = [
      [[file('big.pdf', 'application/pdf', 21 * MB)], 413],
      [[file('big.png', 'image/png', 20 * MB + 1)], 413],
      [[file('long.mp3', 'audio/mpeg', 26 * MB)], 413],
      [[file('run.exe', 'application/octet-stream')], 400],
      [Array.from({ length: 11 }, (_, i) => file(`p${i}.pdf`, 'application/pdf')), 400],
    ];
    for (const [files, status] of cases) {
      const result = await invoke(tools.createAnnouncement, { body: { classId: ids.class, title: 'T', message: 'M' }, files: { files } });
      assert.equal(result.error?.statusCode, status, files[0].originalname);
    }
    assert.deepEqual(f.uploads, []);
    assert.equal(f.saved(), undefined);
    assert.equal(f.events.length, 0);
  } finally { restores.reverse().forEach(restore => restore()); }
});

test('a failed upload creates no announcement and sends no notification', async () => {
  const restores = [];
  try {
    const f = fixtures(restores);
    cloud.uploadToCloudinary = async () => null;
    const result = await invoke(tools.createAnnouncement, { body: { classId: ids.class, title: 'T', message: 'M' }, files: { files: [file('a.pdf', 'application/pdf')] } });
    assert.equal(result.error?.statusCode, 502);
    assert.equal(f.saved(), undefined);
    assert.equal(f.events.length, 0);
  } finally { restores.reverse().forEach(restore => restore()); }
});

test('teacher list and student feed return attachments', async () => {
  const restores = [];
  try {
    patch(User, 'findById', () => ({ select: async () => ({ schoolId: ids.school }) }), restores);
    patch(Class, 'findById', async () => ({ _id: ids.class, teacherId: ids.teacher }), restores);
    const attachments = [
      { url: 'https://res.cloudinary.com/demo/raw/upload/v1/form.pdf', public_id: 'form.pdf', filename: 'form.pdf', kind: 'pdf', mimeType: 'application/pdf', size: 10 },
      { url: 'https://res.cloudinary.com/demo/video/upload/v1/voice.m4a', public_id: 'voice', filename: 'voice.m4a', kind: 'audio', mimeType: 'audio/mp4', size: 20, durationSec: 30 },
    ];
    patch(Announcement, 'find', () => ({ sort: () => ({ lean: async () => [{ _id: ids.record, title: 'T', message: 'M', attachments }] }) }), restores);
    let result = await invoke(tools.listAnnouncements, { query: { classId: ids.class } });
    assert.ifError(result.error);
    assert.equal(result.body.data[0].attachments.length, 2);

    patch(StuAssignToClass, 'find', () => ({ distinct: async () => [ids.class] }), restores);
    Announcement.find = () => ({ sort: () => ({ limit: () => ({ populate: () => ({ populate: () => ({ lean: async () => [{ _id: 'a1', title: 'T', message: 'M', createdAt: new Date(), classId: { _id: ids.class, subject: 'Math', grade: 6 }, teacherId: null, attachments }] }) }) }) }) });
    result = await invoke(feed.feedAnnouncements, { user: { _id: ids.student, type: 'student', role: 'user', schoolId: ids.school } });
    assert.ifError(result.error);
    const [pdf, audio] = result.body.data[0].attachments;
    assert.equal(pdf.kind, 'pdf');
    assert.equal(audio.kind, 'audio');
    assert.equal(audio.durationSec, 30);
    assert.equal(audio.url, attachments[1].url);
  } finally { restores.reverse().forEach(restore => restore()); }
});

test('announcement attachments are registered for Cloudinary cleanup', () => {
  assert.deepEqual(media.mediaFields.Announcement, ['attachments']);
  const assets = media.recordAssets({ attachments: [
    { url: `https://res.cloudinary.com/${config.cloudinary.cloudName}/raw/upload/v1/form.pdf` },
    { url: `https://res.cloudinary.com/${config.cloudinary.cloudName}/video/upload/v1/folder/voice.m4a` },
  ] }, media.mediaFields.Announcement);
  if (config.cloudinary.cloudName) {
    assert.deepEqual(assets.map(a => [a.resourceType, a.publicId]), [['raw', 'form.pdf'], ['video', 'folder/voice']]);
  }
  // The plugin is attached: deleting an announcement stages its files.
  assert.ok(Announcement.schema.s.hooks._pres.get('deleteOne')?.length);
});
