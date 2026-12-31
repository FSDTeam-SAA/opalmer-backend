import AppError from '../errors/AppError';
import { EXEMPLAR_KINDS, EXEMPLAR_LEVELS, FRAMEWORK_SUBJECTS, LANGUAGE_LEVELS, LIBRARY_AUDIENCE, LIBRARY_FRAMEWORKS, LIBRARY_GRADES, LIBRARY_SUBJECTS, LIBRARY_SUPPORTS, LIBRARY_TYPES, LIBRARY_VISIBILITY, SUPPORT_ITEMS, SUPPORT_SECTIONS, libraryGrade, librarySubject } from '../constants/library';
import { isOfferedLanguage, normalizeLanguageCode } from '../constants/languages';
import { optionalText, parseJsonField, parseLinks, requiredTitle } from './resourceContent.service';
import { parseImportCsv } from './schoolImport.service';
import { AcademicStandard } from '../models/academicStandard.model';
import { LibraryResource } from '../models/libraryResource.model';

const listOf = (raw: unknown): unknown[] => {
  const value = parseJsonField(raw);
  if (value === undefined || value === null || value === '') return [];
  return Array.isArray(value) ? value : String(value).split(/[;,|]/).map((item) => item.trim()).filter(Boolean);
};

/** "K;1;2", "3-5", ["K", 1]... in curriculum order. */
export const parseGrades = (raw: unknown): string[] => {
  const found = new Set<string>();
  for (const item of listOf(raw)) {
    const text = String(item).trim();
    const single = libraryGrade(text);
    if (single) { found.add(single); continue; }
    const range = text.match(/^(.+?)\s*(?:-|–|to)\s*([^-–]+)$/i);
    const from = range && libraryGrade(range[1]), to = range && libraryGrade(range[2]);
    if (!from || !to) throw new AppError(400, `Unknown grade "${text}". Use PK, K or 1 to 12`);
    const [a, b] = [LIBRARY_GRADES.indexOf(from as any), LIBRARY_GRADES.indexOf(to as any)];
    if (a > b) throw new AppError(400, `Unknown grade range "${text}"`);
    LIBRARY_GRADES.slice(a, b + 1).forEach((grade) => found.add(grade));
  }
  if (!found.size) throw new AppError(400, 'Choose at least one grade');
  return LIBRARY_GRADES.filter((grade) => found.has(grade));
};

/**
 * A list of questions, or text with one question per line:
 *   What is 2 + 2? | 3 | 4 | 5 | B
 *   Why did the fox hide? | It heard the dog coming.   (open question, sample answer)
 */
export const parseQuestions = (raw: unknown) => {
  // Typed questions may start with a quotation mark or bracket; only a list is JSON.
  const value = typeof raw === 'string' && !/^\s*\[\s*[{\]]/.test(raw) ? raw.trim() : parseJsonField(raw);
  if (value === undefined || value === null || value === '') return [];
  const items = Array.isArray(value) ? value : String(value).split(/\r?\n/).filter((line) => line.trim()).map((line) => {
    const parts = line.split('|').map((part) => part.trim());
    if (parts.length <= 2) return { question: parts[0], sampleAnswer: parts[1] ?? '' };
    const letter = parts.pop()!.toUpperCase();
    return { question: parts[0], options: parts.slice(1), answer: /^[A-F]$/.test(letter) ? letter.charCodeAt(0) - 65 : -1 };
  });
  if (items.length > 40) throw new AppError(400, 'Add at most 40 questions');
  return items.map((item: any, index: number) => {
    const at = `Question ${index + 1}`;
    const question = typeof item?.question === 'string' ? item.question.trim() : '';
    if (!question || question.length > 1000) throw new AppError(400, `${at}: enter the question`);
    const options = (Array.isArray(item.options) ? item.options : []).map((option: unknown) => String(option ?? '').trim()).filter(Boolean);
    const sampleAnswer = optionalText(item.sampleAnswer, `${at} sample answer`, 2000) ?? '';
    if (!options.length) return { question, options, sampleAnswer };
    const answer = Number(item.answer);
    if (options.length < 2 || options.length > 6) throw new AppError(400, `${at}: give 2 to 6 choices`);
    if (item.answer === null || item.answer === '' || !Number.isInteger(answer) || answer < 0 || answer >= options.length) throw new AppError(400, `${at}: mark the correct choice`);
    return { question, options, answer, sampleAnswer };
  });
};

type Framework = (typeof LIBRARY_FRAMEWORKS)[number];
/** "Step-by-Step", "step by step" and "step_by_step" are the same choice. */
const choice = <T extends string>(raw: unknown, allowed: readonly T[], message: string): T | '' => {
  const text = String(raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_').replace(/_exemplar$/, '');
  if (!text) return '';
  if (!allowed.includes(text as T)) throw new AppError(400, message);
  return text as T;
};
/** Several choices, in their usual order and without repeats. */
export const choices = <T extends string>(raw: unknown, allowed: readonly T[], message: string): T[] => {
  const found = listOf(raw).map((item) => choice(item, allowed, message));
  return allowed.filter((item) => found.includes(item));
};
export const parseSupports = (raw: unknown) => choices(raw, LIBRARY_SUPPORTS, `Support section must be one of: ${LIBRARY_SUPPORTS.join(', ')}`);
export const parseFramework = (raw: unknown) => choice(raw, LIBRARY_FRAMEWORKS, 'Framework must be TEKS, CCSS, NGSS or C3');
export const parseSubject = (raw: any) => {
  const subject = LIBRARY_SUBJECTS.includes(raw) ? raw : librarySubject(raw);
  if (!subject) throw new AppError(400, 'Subject must be Math, Science, Social Studies or ELA/Reading');
  return subject as (typeof LIBRARY_SUBJECTS)[number];
};
export const assertFramework = (framework: string, subject: string) => {
  if (framework && !(FRAMEWORK_SUBJECTS[framework as Framework] as readonly string[]).includes(subject)) {
    throw new AppError(400, `${framework.toUpperCase()} does not cover this subject`);
  }
};
/** "TEKS 6.4(B)" is stored as "6.4(B)" once the framework is known. */
export const standardCode = (raw: unknown, framework: string) => {
  const text = String(raw ?? '').trim();
  return framework && text.toLowerCase().startsWith(framework) ? text.slice(framework.length).replace(/^[\s:]+/, '') || text : text;
};

/** Settles the fields that depend on each other. `item` is the whole resource as it will be saved. */
export const settleResource = async (item: any): Promise<Record<string, any>> => {
  const exemplar = item.type === 'exemplar';
  const framework = item.framework ?? '', standard = standardCode(item.standard, framework);
  assertFramework(framework, item.subject);
  const supports: string[] = item.supports ?? [];
  const exemplarKind = exemplar ? item.exemplarKind || 'teacher' : '';
  const out: Record<string, any> = {
    standard, exemplarKind, exemplarLevel: exemplarKind === 'student' ? item.exemplarLevel ?? '' : '',
    supportItems: (item.supportItems ?? []).filter((name: string) => supports.some((section) => (SUPPORT_SECTIONS as Record<string, readonly string[]>)[section]?.includes(name))),
    languageLevels: supports.includes('eb') ? item.languageLevels ?? [] : [],
    ...(exemplar ? { relatedTo: null } : {}),
  };
  // The objective comes from the verified list unless the author wrote their own.
  if (!item.objective && framework && standard) {
    const found = await AcademicStandard.findOne({ framework, subject: item.subject, code: standard }).select('objective').lean();
    if (found) out.objective = found.objective;
  }
  return out;
};

/** Reads resource fields from a form or CSV row. With `partial`, missing fields are left alone. */
export const libraryFields = (body: any, partial = false): Record<string, any> => {
  const out: Record<string, any> = {};
  const sent = (key: string) => !partial || body[key] !== undefined;
  if (sent('title')) out.title = requiredTitle(body.title);
  if (sent('grades')) out.grades = parseGrades(body.grades);
  if (sent('subject')) {
    out.subject = parseSubject(body.subject);
  }
  if (sent('type')) {
    out.type = String(body.type ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (!LIBRARY_TYPES.includes(out.type)) throw new AppError(400, `Type must be one of: ${LIBRARY_TYPES.join(', ')}`);
  }
  if (body.framework !== undefined) out.framework = parseFramework(body.framework);
  if (body.exemplarKind !== undefined) out.exemplarKind = choice(body.exemplarKind, EXEMPLAR_KINDS, 'Exemplar type must be Teacher, Step-by-Step, Annotated, Video, Student or Error Analysis');
  if (body.exemplarLevel !== undefined) out.exemplarLevel = choice(body.exemplarLevel, EXEMPLAR_LEVELS, 'Level must be below, approaching, meets or exceeds');
  if (body.supports !== undefined) out.supports = parseSupports(body.supports);
  if (body.supportItems !== undefined) out.supportItems = choices(body.supportItems, SUPPORT_ITEMS, `Support type must be one of: ${SUPPORT_ITEMS.join(', ')}`);
  if (body.languageLevels !== undefined) out.languageLevels = choices(body.languageLevels, LANGUAGE_LEVELS, `Language level must be one of: ${LANGUAGE_LEVELS.join(', ')}`);
  if (body.visibility !== undefined && body.visibility !== '') out.visibility = choice(body.visibility, LIBRARY_VISIBILITY, 'Share with private, school or everyone');
  if (body.language !== undefined && body.language !== '') {
    out.language = normalizeLanguageCode(body.language);
    if (out.language === 'en-GB') out.language = 'en';
    if (!isOfferedLanguage(out.language)) throw new AppError(400, 'Choose a supported language');
  }
  if (body.audience !== undefined && body.audience !== '') {
    const audience = listOf(body.audience).map((item) => String(item).toLowerCase().replace(/s$/, ''));
    if (!audience.length || audience.some((item) => !LIBRARY_AUDIENCE.includes(item as any))) throw new AppError(400, 'Audience must be student, parent or teacher');
    out.audience = [...new Set(audience)];
  } else if (!partial && out.supports?.length) out.audience = ['teacher']; // Teaching supports are for staff unless the author says otherwise.
  for (const [key, label, max] of [['description', 'Description', 2000], ['topic', 'Topic', 120], ['standard', 'Standard', 120], ['objective', 'Learning objective', 1000], ['body', 'Text', 30000], ['exemplar', 'Exemplar', 10000], ['provider', 'Provider', 200], ['license', 'License', 200]] as const) {
    const text = optionalText(body[key], label, max);
    if (text !== undefined) out[key] = text;
  }
  const links = parseLinks(body.links);
  if (links) out.links = links;
  if (body.questions !== undefined) out.questions = parseQuestions(body.questions);
  return out;
};

export const assertHasContent = (item: any) => {
  if (!item.links?.length && !item.files?.length && !item.body && !item.questions?.length && !item.exemplar) {
    throw new AppError(400, 'Add a link, a file, text or questions so there is something to open');
  }
  if ((item.type === 'video' || (item.type === 'exemplar' && item.exemplarKind === 'video')) && !item.links?.length) throw new AppError(400, 'Paste the video link');
};

export const LIBRARY_CSV_COLUMNS = ['title', 'description', 'grades', 'subject', 'topic', 'framework', 'standard', 'objective', 'type', 'exemplar_type', 'supports', 'support_items', 'language_levels', 'language', 'audience', 'url', 'provider', 'license', 'body', 'questions', 'exemplar', 'featured'];
export type LibraryRow = { row: number; title: string; status: 'ready' | 'created' | 'error'; error?: string };

export const importLibrary = async (csv: unknown, options: { commit: boolean; publish: boolean; createdBy: any }) => {
  if (typeof csv !== 'string' || !csv.trim() || Buffer.byteLength(csv) > 700 * 1024) throw new AppError(400, 'Choose a CSV file up to 700 KB');
  const parsed = parseImportCsv(csv);
  const headers = (parsed.shift()?.cells ?? []).map((header) => header.toLowerCase());
  const missing = ['title', 'grades', 'subject', 'type'].filter((column) => !headers.includes(column));
  const unknown = headers.filter((header) => !LIBRARY_CSV_COLUMNS.includes(header));
  if (missing.length || unknown.length || new Set(headers).size !== headers.length) {
    throw new AppError(400, `Use the CSV template.${missing.length ? ` Missing: ${missing.join(', ')}.` : ''}${unknown.length ? ` Unknown: ${unknown.join(', ')}.` : ''}`);
  }
  if (!parsed.length || parsed.length > 500) throw new AppError(400, 'Upload between 1 and 500 resources');
  const seen = new Set<string>();
  const rows: LibraryRow[] = [];
  for (const { row, cells } of parsed) {
    const values: any = Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? '']));
    const result: LibraryRow = { row, title: values.title ?? '', status: 'ready' };
    rows.push(result);
    try {
      if (cells.length !== headers.length) throw new AppError(400, 'Column count does not match the header');
      const { url, featured, exemplar_type: exemplarKind, support_items: supportItems, language_levels: languageLevels, ...rest } = values;
      const fields = libraryFields({ ...rest, exemplarKind, supportItems, languageLevels, ...(url ? { links: String(url).split(/\s+/) } : {}) });
      Object.assign(fields, await settleResource(fields));
      assertHasContent(fields);
      const key = JSON.stringify([fields.title.toLowerCase(), fields.subject, fields.type, fields.language ?? 'en']);
      if (seen.has(key)) throw new AppError(400, 'Listed twice in this file');
      seen.add(key);
      const same = await LibraryResource.exists({ title: fields.title, subject: fields.subject, type: fields.type, language: fields.language ?? 'en' });
      if (same) throw new AppError(400, 'Already in the library');
      const document = new LibraryResource({ ...fields, featured: /^(yes|true|1)$/i.test(featured ?? ''), status: options.publish ? 'published' : 'draft', createdBy: options.createdBy });
      await document.validate();
      if (options.commit) { await document.save(); result.status = 'created'; }
    } catch (error: any) {
      result.status = 'error';
      result.error = error instanceof AppError || error?.name === 'ValidationError' ? error.message : 'Could not be saved. Try again.';
    }
  }
  const count = (status: string) => rows.filter((row) => row.status === status).length;
  return { committed: options.commit, total: rows.length, ready: count('ready'), created: count('created'), failed: count('error'), rows };
};

const STOP = new Set('about after again also and answer assignment because before class complete each essay explain find for from grade have homework how into lesson make more name number page paper problem problems question questions quiz read show solve student students teacher test that the their them then there these they this three through two unit use using using want what when where which why will with word work worksheet write your'.split(' '));
export const keywords = (text: string): string[] => [...new Set((text.toLowerCase().match(/[\p{L}\p{N}.]{3,}/gu) ?? [])
  .map((word) => word.replace(/^\.+|\.+$/g, '')).filter((word) => word.length > 2 && !STOP.has(word)))].slice(0, 60);
const stem = (word: string) => word.replace(/(ies|es|s|ing|ed)$/, '');

export type Need = { subject?: string | null; grade?: string | null; text?: string; standards?: string[] };
/**
 * Plain keyword, standard, subject and grade matching. No AI is involved, so
 * it is safe to use for students and parents.
 */
export const scoreResource = (resource: any, need: Need): number => {
  const words = keywords(need.text ?? '').map(stem);
  const strong = new Set(keywords(`${resource.title} ${resource.topic}`).map(stem));
  const weak = new Set(keywords(`${resource.description ?? ''} ${resource.objective ?? ''}`).map(stem));
  let score = words.reduce((sum, word) => sum + (strong.has(word) ? 4 : weak.has(word) ? 1 : 0), 0);
  const standard = String(resource.standard ?? '').toLowerCase();
  if (standard && need.standards?.some((item) => item && (standard.includes(item.toLowerCase()) || item.toLowerCase().includes(standard)))) score += 10;
  if (need.subject && resource.subject === need.subject) score += 2;
  if (need.grade && resource.grades?.includes(need.grade)) score += 2;
  if (resource.featured) score += 1;
  return score;
};
