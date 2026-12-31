import AppError from '../errors/AppError';
import catchAsync from '../utils/catchAsync';
import { deliverFiles } from '../utils/cloudinary';
import { toCsv } from '../utils/csv';
import { EXEMPLAR_KINDS, LANGUAGE_LEVELS, libraryGrade, librarySubject, LIBRARY_SUPPORTS, SUPPORT_ITEMS, LIBRARY_FRAMEWORKS, LIBRARY_GRADES, LIBRARY_STATUS, LIBRARY_SUBJECTS, LIBRARY_TYPES } from '../constants/library';
import { objectId, sameId } from '../services/access.service';
import { importStandards, standardCounts, STANDARD_CSV_COLUMNS } from '../services/academicStandard.service';
import { checkLink } from '../services/linkCheck.service';
import { assertHasContent, importLibrary, libraryFields, LIBRARY_CSV_COLUMNS, Need, parseFramework, parseSupports, scoreResource, settleResource } from '../services/library.service';
import { mergeAttachments, parseIdList, uploadAttachments, uploadedFiles } from '../services/resourceContent.service';
import { AcademicStandard } from '../models/academicStandard.model';
import { Audit } from '../models/audit.model';
import { Class } from '../models/class.model';
import { Homework } from '../models/homework.model';
import { LibraryResource } from '../models/libraryResource.model';
import { LibrarySave } from '../models/librarySave.model';
import { ParentsChild } from '../models/parentsChild.model';
import { Quiz } from '../models/quiz.model';
import { QuizResult } from '../models/quizResult.model';
import { StuAssignToClass } from '../models/stuAssignToClass.model';
import { Submission } from '../models/submission.model';
import { User } from '../models/user.model';

// One library for the whole platform. Only the platform admin publishes;
// teachers and school administrators submit resources for approval.
const isAdmin = (actor: any) => actor.role === 'admin';
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const LIST_FIELDS = '-body -questions -exemplar';

const family = (actor: any) => actor.role === 'user' && ['student', 'parent'].includes(actor.type);
/** A parent belongs to the schools of their children. */
const schoolsOf = async (actor: any): Promise<any[]> => {
  const own = actor.schoolId ? [actor.schoolId] : [];
  if (actor.role !== 'user' || actor.type !== 'parent') return own;
  const children = await ParentsChild.find({ parentId: actor._id }).distinct('childId');
  return [...own, ...(await User.find({ _id: { $in: children }, schoolId: { $ne: null } }).distinct('schoolId'))];
};
/**
 * What this person may open: published resources meant for them, shared with
 * everyone or with their school. Staff see every audience.
 */
const readable = async (actor: any): Promise<Record<string, any>> => ({
  status: 'published',
  ...(family(actor) ? { audience: actor.type } : {}),
  ...(isAdmin(actor) ? { visibility: { $ne: 'private' } }
    : { $or: [{ visibility: { $nin: ['private', 'school'] } }, { visibility: 'school', schoolId: { $in: await schoolsOf(actor) } }] }),
});
/** Also the person's own uploads, whatever their status. */
const readableOrOwn = async (actor: any) => ({ $or: [await readable(actor), { createdBy: actor._id }] });
/** A private item is its owner's alone; even the admin does not see it. */
const notOthersPrivate = (actor: any) => ({ $or: [{ visibility: { $ne: 'private' } }, { createdBy: actor._id }] });
const view = (resource: any, actor: any) => {
  const { linkProblems, linkStatus, linkCheckedAt, reviewNote, createdBy, schoolId, ...rest } = resource;
  const mine = sameId(createdBy, actor._id);
  return deliverFiles({ ...rest, mine, ...(isAdmin(actor) || mine ? { reviewNote } : {}), ...(isAdmin(actor) ? { linkProblems, linkStatus, linkCheckedAt, createdBy, schoolId } : {}) });
};
const savedIds = async (actor: any, ids: any[]) => new Set((await LibrarySave.find({ userId: actor._id, resourceId: { $in: ids } }).distinct('resourceId')).map(String));

const searchFilter = (query: any) => {
  const and: any[] = [];
  const pick = (key: string, allowed: readonly string[]) => {
    const value = String(query[key] ?? '').trim();
    if (!value) return;
    if (!allowed.includes(value)) throw new AppError(400, `Choose a valid ${key}`);
    and.push({ [key]: value });
  };
  pick('subject', LIBRARY_SUBJECTS); pick('type', LIBRARY_TYPES); pick('framework', LIBRARY_FRAMEWORKS); pick('exemplarKind', EXEMPLAR_KINDS);
  if (query.grade !== undefined && query.grade !== '') {
    const grade = libraryGrade(query.grade);
    if (!grade) throw new AppError(400, 'Choose a valid grade');
    and.push({ grades: grade });
  }
  // Several sections bring everything that belongs to any of them.
  const supports = parseSupports(query.supports);
  if (supports.length) and.push({ supports: { $in: supports } });
  const supportItem = String(query.supportItem ?? '').trim();
  if (supportItem) {
    if (!SUPPORT_ITEMS.includes(supportItem)) throw new AppError(400, 'Choose a valid support type');
    and.push({ supportItems: supportItem });
  }
  const level = String(query.languageLevel ?? '').trim();
  if (level) {
    if (!LANGUAGE_LEVELS.includes(level as any)) throw new AppError(400, 'Choose a valid language level');
    // A resource without levels suits all of them.
    and.push({ $or: [{ languageLevels: level }, { languageLevels: { $in: [null, []] } }] });
  }
  if (query.language) and.push({ language: String(query.language) });
  for (const [key, max] of [['topic', 120], ['objective', 1000]] as const) {
    const text = String(query[key] ?? '').trim().slice(0, max);
    if (text) and.push({ [key]: { $regex: literal(text), $options: 'i' } });
  }
  // "6.1" must not also bring "6.10" or "16.1".
  const standard = String(query.standard ?? '').trim().slice(0, 120);
  if (standard) and.push({ standard: { $regex: `${/^\d/.test(standard) ? '(?<!\\d)' : ''}${literal(standard)}${/\d$/.test(standard) ? '(?!\\d)' : ''}`, $options: 'i' } });
  if (query.featured === 'true') and.push({ featured: true });
  // Every word must appear somewhere, in any order.
  for (const word of String(query.q ?? '').trim().slice(0, 100).split(/\s+/).filter(Boolean)) {
    const match = { $regex: literal(word), $options: 'i' };
    and.push({ $or: ['title', 'description', 'topic', 'standard', 'objective', 'provider'].map((field) => ({ [field]: match })) });
  }
  return and;
};
const sendPage = async (req: any, res: any, conditions: any[], extra: any = {}) => {
  const filter = conditions.length ? { $and: conditions } : {};
  const limit = Math.min(100, Math.max(1, Math.trunc(Number(req.query.limit)) || 20));
  const total = await LibraryResource.countDocuments(filter);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(totalPages, Math.max(1, Math.trunc(Number(req.query.page)) || 1));
  const rows = await LibraryResource.find(filter).select(LIST_FIELDS).sort({ featured: -1, createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean();
  const saved = await savedIds(req.user, rows.map((row) => row._id));
  res.json({ success: true, data: rows.map((row) => ({ ...view(row, req.user), saved: saved.has(String(row._id)) })), meta: { page, limit, total, totalPages, ...extra } });
};

/** GET /library?q=&grade=&subject=&framework=&standard=&topic=&objective=&language=&type=&exemplarKind=&featured= */
export const listLibrary = catchAsync(async (req, res) => sendPage(req, res, [await readable(req.user), ...searchFilter(req.query)]));

/** GET /library/saved : "My Library", still limited to what the person may open today. */
export const savedLibrary = catchAsync(async (req, res) => {
  const ids = await LibrarySave.find({ userId: req.user!._id }).distinct('resourceId');
  await sendPage(req, res, [{ _id: { $in: ids } }, await readableOrOwn(req.user), ...searchFilter(req.query)]);
});
const reachable = async (req: any) => {
  const _id = objectId(req.params.id, 'resource ID');
  if (!await LibraryResource.exists({ $and: [{ _id }, await readableOrOwn(req.user)] })) throw new AppError(404, 'Resource not found');
  return _id;
};
export const saveResource = catchAsync(async (req, res) => {
  const key = { userId: req.user!._id, resourceId: await reachable(req) };
  await LibrarySave.updateOne(key, { $setOnInsert: key }, { upsert: true });
  res.json({ success: true, message: 'Saved to My Library', data: { saved: true } });
});
export const unsaveResource = catchAsync(async (req, res) => {
  await LibrarySave.deleteOne({ userId: req.user!._id, resourceId: objectId(req.params.id, 'resource ID') });
  res.json({ success: true, message: 'Removed from My Library', data: { saved: false } });
});

/**
 * GET /library/standards?framework=&grade=&subject=&q= : choices for the
 * standard, topic and learning objective. The verified list comes first, then
 * what authors entered for resources this person can open.
 */
export const libraryStandards = catchAsync(async (req, res) => {
  const { framework, grade, subject } = req.query as any;
  const scope = searchFilter({ framework, grade, subject });
  const match = { $regex: literal(String(req.query.q ?? '').trim().slice(0, 100)), $options: 'i' };
  const [official, used]: any[][] = await Promise.all([
    AcademicStandard.find({ $and: [...scope, { $or: ['code', 'topic', 'objective'].map((field) => ({ [field]: match })) }] })
      .sort({ code: 1 }).collation({ locale: 'en', numericOrdering: true }).limit(500).lean(),
    LibraryResource.aggregate([
      { $match: { $and: [await readable(req.user), ...scope, { $or: ['standard', 'topic', 'objective'].map((field) => ({ [field]: match })) }, { $or: [{ standard: { $nin: ['', null] } }, { objective: { $nin: ['', null] } }] }] } },
      { $group: { _id: { framework: '$framework', subject: '$subject', code: '$standard', topic: '$topic', objective: '$objective' } } },
      { $sort: { '_id.code': 1, '_id.topic': 1, '_id.objective': 1 } }, { $limit: 300 },
    ]),
  ]);
  const key = (item: any) => [item.framework, item.subject, item.code, item.objective].join('|').toLowerCase();
  const known = new Set(official.map(key));
  const row = (item: any, verified: boolean) => ({ framework: item.framework ?? '', subject: item.subject, code: item.code ?? '', topic: item.topic ?? '', objective: item.objective ?? '', verified });
  res.json({ success: true, data: [...official.map((item) => row(item, true)), ...used.map((item) => item._id).filter((item) => !known.has(key(item))).map((item) => row(item, false))] });
});
export const standardsSummary = catchAsync(async (_req, res) => res.json({ success: true, data: await standardCounts() }));
export const standardsTemplate = catchAsync(async (_req, res) => {
  res.type('text/csv').attachment('standards-template.csv').send(toCsv(STANDARD_CSV_COLUMNS, [['TEKS', 'EXAMPLE-1', '6', 'Math', 'Topic name', 'Replace this row with the official wording of the standard.']]));
});
/** POST /library/standards/import { csv, commit } : commit=false only checks the file. */
export const importStandardsCsv = catchAsync(async (req, res) => {
  const commit = req.body.commit === true;
  const data = await importStandards(req.body.csv, commit);
  if (commit) await Audit.create({ actorId: req.user!._id, action: 'admin.library.standards.import', detail: { created: data.created, updated: data.updated, failed: data.failed } });
  res.json({ success: true, data });
});
/** Removes one framework's list. Resources keep the standard and objective they already have. */
export const deleteStandards = catchAsync(async (req, res) => {
  const framework = parseFramework(req.params.framework);
  if (!framework) throw new AppError(400, 'Choose a framework');
  const { deletedCount } = await AcademicStandard.deleteMany({ framework });
  await Audit.create({ actorId: req.user!._id, action: 'admin.library.standards.delete', resource: framework, detail: { count: deletedCount } });
  res.json({ success: true, message: `${deletedCount} standard${deletedCount === 1 ? '' : 's'} removed`, data: { count: deletedCount } });
});

/** GET /library/facets : filter choices that actually have content, and how many exemplars each tab holds. */
export const libraryFacets = catchAsync(async (req, res) => {
  const { subject, grade, framework, type, standard, topic, objective, language } = req.query as any;
  const access = await readable(req.user);
  const filter = { $and: [access, ...searchFilter({ subject, grade, framework, type })] };
  const support = [access, ...searchFilter({ subject, grade })];
  const [supportTotal, sections]: [number, any[]] = await Promise.all([
    LibraryResource.countDocuments({ $and: [...support, { supports: { $in: LIBRARY_SUPPORTS } }] }),
    LibraryResource.aggregate([{ $match: { $and: support } }, { $unwind: '$supports' }, { $group: { _id: '$supports', count: { $sum: 1 } } }]),
  ]);
  const kinds: any[] = await LibraryResource.aggregate([
    { $match: { $and: [access, ...searchFilter({ subject, grade, framework, standard, topic, objective, language, type: 'exemplar' })] } },
    { $group: { _id: '$exemplarKind', count: { $sum: 1 } } },
  ]);
  const [topics, standards, languages, types] = await Promise.all((['topic', 'standard', 'language', 'type'] as const).map((field) => LibraryResource.distinct(field, filter)));
  const clean = (values: any[]) => values.filter(Boolean).sort((a, b) => String(a).localeCompare(String(b)));
  res.json({ success: true, data: { grades: LIBRARY_GRADES, subjects: LIBRARY_SUBJECTS, topics: clean(topics), standards: clean(standards), languages: clean(languages), types: clean(types), frameworks: LIBRARY_FRAMEWORKS, exemplarKinds: Object.fromEntries(EXEMPLAR_KINDS.map((kind) => [kind, kinds.find((row) => row._id === kind)?.count ?? 0])),
    supportTotal, supports: Object.fromEntries(LIBRARY_SUPPORTS.map((section) => [section, sections.find((row) => row._id === section)?.count ?? 0])) } });
});

/** GET /library/manage : admin sees everything; staff see what they submitted. */
export const manageLibrary = catchAsync(async (req, res) => {
  const conditions = searchFilter(req.query);
  conditions.push(isAdmin(req.user) ? notOthersPrivate(req.user) : { createdBy: req.user!._id });
  if (req.query.status) {
    if (!LIBRARY_STATUS.includes(req.query.status as any)) throw new AppError(400, 'Choose a valid status');
    conditions.push({ status: req.query.status });
  }
  if (req.query.linkStatus) conditions.push({ linkStatus: String(req.query.linkStatus) });
  await sendPage(req, res, conditions, isAdmin(req.user) ? { pending: await LibraryResource.countDocuments({ status: 'pending' }), broken: await LibraryResource.countDocuments({ linkStatus: 'broken' }) } : {});
});

const findResource = async (id: unknown, actor: any) => {
  const resource = await LibraryResource.findOne({ $and: [{ _id: objectId(id, 'resource ID') }, notOthersPrivate(actor)] });
  if (!resource) throw new AppError(404, 'Resource not found');
  return resource;
};
export const getLibraryResource = catchAsync(async (req, res) => {
  const actor = req.user as any;
  const access = isAdmin(actor) ? notOthersPrivate(actor) : await readableOrOwn(actor);
  const resource: any = await LibraryResource.findOne({ $and: [{ _id: objectId(req.params.id, 'resource ID') }, access] }).lean();
  if (!resource) throw new AppError(404, 'Resource not found');
  // Everything that teaches the same expectation: linked by hand, by standard or by objective.
  const linked: any[] = [{ relatedTo: resource._id }];
  if (resource.relatedTo) linked.push({ _id: resource.relatedTo }, { relatedTo: resource.relatedTo });
  if (resource.framework && resource.standard) linked.push({ framework: resource.framework, standard: resource.standard, subject: resource.subject });
  if (resource.objective) linked.push({ objective: resource.objective, subject: resource.subject });
  const related: any[] = await LibraryResource.find({ $and: [{ _id: { $ne: resource._id } }, { $or: linked }, await readable(actor)] }).select(LIST_FIELDS).sort({ featured: -1, createdAt: -1 }).limit(30).lean();
  const byHand = (row: any) => Number(sameId(row.relatedTo, resource._id) || sameId(row._id, resource.relatedTo));
  related.sort((a, b) => byHand(b) - byHand(a));
  const saved = await savedIds(actor, [resource._id]);
  res.json({ success: true, data: { ...view(resource, actor), saved: saved.has(String(resource._id)), related: related.map((row) => view(row, actor)) } });
});

const statusFor = (actor: any, requested: unknown, fallback: string, visibility: string) => {
  if (visibility === 'private') return 'draft';
  if (!isAdmin(actor)) return requested === 'draft' ? 'draft' : 'pending';
  if (requested === undefined || requested === '') return fallback;
  if (!LIBRARY_STATUS.includes(requested as any)) throw new AppError(400, 'Choose a valid status');
  return String(requested);
};
const flag = (value: unknown) => value === true || value === 'true';
const savedMessage = (resource: any) => resource.visibility === 'private' ? 'Saved. Only you can see it.' : resource.status === 'pending' ? 'Sent to the admin for approval' : 'Resource saved';
/** Fields that need the whole resource, the author or another record to be checked. */
const settle = async (actor: any, body: any, item: any, before?: any) => {
  const out = await settleResource(item);
  if (out.exemplarKind === 'student' && !flag(body.studentWorkConfirmed)) {
    throw new AppError(400, 'Confirm that the student and family gave permission and that names, faces and other details are removed');
  }
  if (body.relatedTo !== undefined && item.type !== 'exemplar') {
    const id = String(body.relatedTo ?? '').trim();
    if (id && !sameId(id, before?.relatedTo)) {
      const target = await LibraryResource.exists({ $and: [{ _id: objectId(id, 'exemplar ID'), type: 'exemplar' }, await readableOrOwn(actor)] });
      if (!target) throw new AppError(400, 'Choose an exemplar you can open');
    }
    out.relatedTo = id || null;
  }
  const owner = !before || sameId(before.createdBy, actor._id);
  if (item.visibility === 'private' && !owner) throw new AppError(400, 'Only the author can make a resource private. Unpublish it instead.');
  out.schoolId = owner ? actor.schoolId ?? null : before.schoolId;
  if (item.visibility === 'school' && !out.schoolId) throw new AppError(400, 'The author has no school. Share with everyone instead.');
  return out;
};

/** POST /library (JSON or multipart with `files`) */
export const createLibraryResource = catchAsync(async (req, res) => {
  const actor = req.user as any;
  const fields = libraryFields(req.body);
  if (!flag(req.body.rightsConfirmed)) throw new AppError(400, 'Confirm that this resource may be shared and contains no student information');
  const files = uploadedFiles(req, 'files');
  Object.assign(fields, await settle(actor, req.body, fields));
  assertHasContent({ ...fields, files });
  const status = statusFor(actor, req.body.status, 'draft', fields.visibility);
  const resource = await LibraryResource.create({ ...fields, files: await uploadAttachments(files), status, featured: isAdmin(actor) && flag(req.body.featured), createdBy: actor._id });
  res.status(201).json({ success: true, message: savedMessage(resource), data: view(resource.toObject(), actor) });
});

/** PATCH /library/:id : a staff edit goes back to the admin for approval. */
export const updateLibraryResource = catchAsync(async (req, res) => {
  const actor = req.user as any;
  const resource: any = await findResource(req.params.id, actor);
  if (!isAdmin(actor) && !sameId(resource.createdBy, actor._id)) throw new AppError(403, 'You can only edit resources you submitted');
  const fields = libraryFields(req.body, true);
  Object.assign(fields, await settle(actor, req.body, { ...resource.toObject(), ...fields }, resource));
  const remove = parseIdList(req.body.removeFiles), files = uploadedFiles(req, 'files');
  const placeholder = mergeAttachments(resource.files, remove, files.map(() => ({ url: '', public_id: '', filename: '', mimeType: '' })));
  assertHasContent({ ...resource.toObject(), ...fields, files: placeholder });
  if (remove.length || files.length) resource.files = mergeAttachments(resource.files, remove, await uploadAttachments(files));
  resource.set(fields);
  if (fields.links) resource.set({ linkStatus: 'unchecked', linkProblems: [], linkCheckedAt: undefined });
  resource.status = statusFor(actor, req.body.status, resource.status, resource.visibility);
  if (isAdmin(actor) && req.body.featured !== undefined) resource.featured = flag(req.body.featured);
  await resource.save();
  res.json({ success: true, message: savedMessage(resource), data: view(resource.toObject(), actor) });
});

export const deleteLibraryResource = catchAsync(async (req, res) => {
  const actor = req.user as any;
  const resource: any = await findResource(req.params.id, actor);
  if (!isAdmin(actor)) {
    if (!sameId(resource.createdBy, actor._id)) throw new AppError(403, 'You can only delete resources you submitted');
    if (resource.status === 'published') throw new AppError(409, 'This resource is published. Ask the admin to remove it.');
  }
  await LibraryResource.findOneAndDelete({ _id: resource._id });
  await LibrarySave.deleteMany({ resourceId: resource._id });
  res.json({ success: true, message: 'Resource deleted' });
});

/** POST /library/bulk { ids, action, note? } (admin) */
export const bulkLibrary = catchAsync(async (req, res) => {
  const { ids: raw, action } = req.body ?? {};
  if (!Array.isArray(raw) || !raw.length || raw.length > 200) throw new AppError(400, 'Choose 1 to 200 resources');
  const ids = raw.map((id) => objectId(id, 'resource ID'));
  const target = { $and: [{ _id: { $in: ids } }, { visibility: { $ne: 'private' } }] };
  const note = String(req.body.note ?? '').trim().slice(0, 1000);
  const changes: Record<string, any> = {
    publish: { status: 'published', reviewNote: '' }, unpublish: { status: 'draft' }, reject: { status: 'rejected', reviewNote: note },
    feature: { featured: true }, unfeature: { featured: false },
  };
  let count = 0;
  if (action === 'delete') {
    const found = await LibraryResource.find(target).distinct('_id');
    count = (await LibraryResource.deleteMany(target)).deletedCount;
    await LibrarySave.deleteMany({ resourceId: { $in: found } });
  }
  else if (typeof action === 'string' && Object.keys(changes).includes(action)) {
    if (action === 'reject' && !note) throw new AppError(400, 'Tell the author why it was not approved');
    count = (await LibraryResource.updateMany(target, { $set: changes[action] })).matchedCount;
  } else throw new AppError(400, 'Choose what to do with the selected resources');
  await Audit.create({ actorId: req.user!._id, action: `admin.library.${action}`, resource: ids.join(',') });
  res.json({ success: true, message: `${count} resource${count === 1 ? '' : 's'} updated`, data: { count } });
});

export const libraryTemplate = catchAsync(async (_req, res) => {
  const sample = ['Adding fractions with the same denominator', 'Short practice with an answer key', '4;5', 'Math', 'Fractions', '', '', 'Students will be able to add fractions with the same denominator.', 'practice', '', '', '', '', 'en', 'student;parent;teacher', '', 'School', 'Original', 'Add the top numbers and keep the bottom number.', 'What is 1/5 + 2/5? | 2/5 | 3/5 | 3/10 | B\nExplain why the bottom number stays the same. | The size of each piece does not change.', '', 'no'];
  res.type('text/csv').attachment('library-template.csv').send(toCsv(LIBRARY_CSV_COLUMNS, [sample]));
});
/** POST /library/import { csv, commit, publish, rightsConfirmed } : commit=false only checks the file. */
export const importLibraryCsv = catchAsync(async (req, res) => {
  const commit = req.body.commit === true;
  if (commit && req.body.rightsConfirmed !== true) throw new AppError(400, 'Confirm that these resources may be shared');
  const data = await importLibrary(req.body.csv, { commit, publish: req.body.publish === true, createdBy: req.user!._id });
  if (commit) await Audit.create({ actorId: req.user!._id, action: 'admin.library.import', detail: { created: data.created, failed: data.failed } });
  res.json({ success: true, data });
});

/** POST /library/check-links { ids?, before? } : 25 per call, oldest check first. */
export const checkLibraryLinks = catchAsync(async (req, res) => {
  const before = req.body?.before ? new Date(req.body.before) : new Date();
  if (Number.isNaN(before.getTime())) throw new AppError(400, 'Invalid date');
  const filter: any = { 'links.0': { $exists: true }, $or: [{ linkCheckedAt: null }, { linkCheckedAt: { $lt: before } }] };
  if (Array.isArray(req.body?.ids)) filter._id = { $in: req.body.ids.slice(0, 200).map((id: unknown) => objectId(id, 'resource ID')) };
  const rows: any[] = await LibraryResource.find(filter).select('links').sort({ linkCheckedAt: 1 }).limit(25).lean();
  let broken = 0;
  const check = async (row: any) => {
    const results = await Promise.all(row.links.map(async (link: any) => ({ url: link.url, ...(await checkLink(link.url)) })));
    const bad = results.filter((item) => item.status !== 'ok');
    const linkStatus = bad.some((item) => item.status === 'broken') ? 'broken' : bad.length ? 'unknown' : 'ok';
    if (linkStatus === 'broken') broken++;
    await LibraryResource.updateOne({ _id: row._id }, { $set: { linkStatus, linkCheckedAt: new Date(), linkProblems: bad.map((item) => `${item.url}: ${item.reason}`) } });
  };
  for (let i = 0; i < rows.length; i += 5) await Promise.all(rows.slice(i, i + 5).map(check));
  res.json({ success: true, data: { checked: rows.length, broken, remaining: await LibraryResource.countDocuments(filter), before: before.toISOString() } });
});

const bestFor = async (actor: any, need: Need, minimum: number, limit = 6) => {
  const filter: any = { ...(await readable(actor)), ...(need.subject ? { subject: need.subject } : {}), ...(need.grade ? { grades: need.grade } : {}) };
  const rows: any[] = await LibraryResource.find(filter).select(LIST_FIELDS).sort({ featured: -1, createdAt: -1 }).limit(500).lean();
  return rows.map((row) => ({ row, score: scoreResource(row, need) })).filter((item) => item.score >= minimum)
    .sort((a, b) => b.score - a.score).slice(0, limit).map((item) => view(item.row, actor));
};

/** POST /library/suggest { text, subject?, grade?, standards? } : teachers, while writing homework. */
export const suggestLibrary = catchAsync(async (req, res) => {
  const text = String(req.body.text ?? '').slice(0, 20000);
  const need: Need = { text, subject: librarySubject(req.body.subject), grade: libraryGrade(req.body.grade), standards: Array.isArray(req.body.standards) ? req.body.standards.map(String).slice(0, 20) : [] };
  if (!text.trim() && !need.subject) throw new AppError(400, 'Enter a title, instructions or a subject first');
  // Something in the text or standard has to match, not only grade and subject.
  res.json({ success: true, data: await bestFor(req.user, need, text.trim() ? 7 : 2) });
});

const WEAK = 70;
/** GET /library/recommended?studentId= : from released grades below 70%, otherwise the student's own classes. */
export const recommendedLibrary = catchAsync(async (req, res) => {
  const actor = req.user as any;
  let studentId = actor._id;
  if (actor.type === 'parent') {
    studentId = objectId(req.query.studentId, 'student ID');
    if (!await ParentsChild.exists({ parentId: actor._id, childId: studentId })) throw new AppError(403, 'Child access denied');
  } else if (actor.type !== 'student') throw new AppError(403, 'Recommendations are for students and parents');
  const student: any = await User.findById(studentId).select('gradeLevel').lean();
  const grade = student?.gradeLevel === undefined || student?.gradeLevel === null ? null : libraryGrade(student.gradeLevel);
  const [submissions, results] = await Promise.all([
    Submission.find({ studentId, status: 'released', score: { $ne: null } }).sort({ releasedAt: -1 }).limit(40).lean(),
    QuizResult.find({ studentId, gradeStatus: 'released', percentage: { $lt: WEAK } }).select('quizId percentage releasedAt').sort({ releasedAt: -1 }).limit(20).lean(),
  ]);
  const [homework, quizzes]: any[][] = await Promise.all([
    Homework.find({ _id: { $in: submissions.map((row: any) => row.homeworkId) } }).select('title classId pointsPossible standards').lean(),
    Quiz.find({ _id: { $in: results.map((row: any) => row.quizId) } }).select('title classId').lean(),
  ]);
  const low = homework.filter((item) => {
    const row: any = submissions.find((submission: any) => sameId(submission.homeworkId, item._id));
    return row && (100 * row.score) / (item.pointsPossible || 100) < WEAK;
  });
  const weak = [...low, ...quizzes].slice(0, 6);
  const enrolled = await StuAssignToClass.find({ studentId }).distinct('classId');
  const classes: any[] = await Class.find({ _id: { $in: [...enrolled, ...weak.map((item) => item.classId)] } }).select('subject').lean();
  const subjectOf = (classId: any) => librarySubject(classes.find((cls) => sameId(cls._id, classId))?.subject);
  const groups: any[] = [];
  const used = new Set<string>();
  const push = async (reason: string, need: Need, minimum: number, limit: number) => {
    const fresh = (await bestFor(actor, need, minimum, 12)).filter((item: any) => !used.has(String(item._id))).slice(0, limit);
    fresh.forEach((item: any) => used.add(String(item._id)));
    if (fresh.length) groups.push({ reason, resources: fresh });
  };
  for (const item of weak) {
    const subject = subjectOf(item.classId);
    if (subject) await push(`More practice for "${item.title}"`, { subject, grade, text: item.title, standards: item.standards }, 2, 3);
  }
  if (!groups.length) for (const subject of new Set(classes.map((cls) => librarySubject(cls.subject)))) if (subject) await push('For your classes', { subject, grade }, 2, 3);
  res.json({ success: true, data: groups });
});
