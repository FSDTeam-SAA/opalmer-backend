import AppError from '../errors/AppError';
import { LIBRARY_FRAMEWORKS } from '../constants/library';
import { AcademicStandard } from '../models/academicStandard.model';
import { parseImportCsv } from './schoolImport.service';
import { assertFramework, parseFramework, parseGrades, parseSubject, standardCode } from './library.service';

export const STANDARD_CSV_COLUMNS = ['framework', 'code', 'grades', 'subject', 'topic', 'objective'];

/** Checks a standards list and, with `commit`, adds new codes and updates existing ones. */
export const importStandards = async (csv: unknown, commit: boolean) => {
  if (typeof csv !== 'string' || !csv.trim() || Buffer.byteLength(csv) > 700 * 1024) throw new AppError(400, 'Choose a CSV file up to 700 KB');
  const parsed = parseImportCsv(csv);
  const headers = (parsed.shift()?.cells ?? []).map((header) => header.toLowerCase());
  if (['framework', 'code', 'grades', 'subject', 'objective'].some((column) => !headers.includes(column)) ||
      headers.some((header) => !STANDARD_CSV_COLUMNS.includes(header)) || new Set(headers).size !== headers.length) {
    throw new AppError(400, `Use the standards template with these columns: ${STANDARD_CSV_COLUMNS.join(', ')}`);
  }
  if (!parsed.length || parsed.length > 3000) throw new AppError(400, 'Upload between 1 and 3000 standards');
  const seen = new Set<string>(), errors: { row: number; title: string; error: string }[] = [], good: any[] = [];
  for (const { row, cells } of parsed) {
    const values: any = Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? '']));
    try {
      if (cells.length !== headers.length) throw new AppError(400, 'Column count does not match the header');
      const framework = parseFramework(values.framework);
      if (!framework) throw new AppError(400, 'Enter the framework: TEKS, CCSS, NGSS or C3');
      const subject = parseSubject(values.subject);
      assertFramework(framework, subject);
      const item = { framework, subject, code: standardCode(values.code, framework), grades: parseGrades(values.grades), topic: values.topic ?? '', objective: values.objective };
      if (!item.code) throw new AppError(400, 'Enter the standard code');
      if (!item.objective) throw new AppError(400, 'Enter the learning objective');
      const key = `${framework}|${subject}|${item.code}`;
      if (seen.has(key)) throw new AppError(400, 'Listed twice in this file');
      await new AcademicStandard(item).validate();
      seen.add(key); good.push(item);
    } catch (error: any) {
      if (!(error instanceof AppError) && error?.name !== 'ValidationError') throw error;
      errors.push({ row, title: values.code ?? '', error: error.message });
    }
  }
  let created = 0, updated = 0;
  if (commit && good.length) {
    const result = await AcademicStandard.bulkWrite(good.map(({ framework, subject, code, ...rest }) => ({
      updateOne: { filter: { framework, subject, code }, update: { $set: rest }, upsert: true },
    })), { ordered: false });
    created = result.upsertedCount; updated = result.matchedCount;
  }
  return { committed: commit, total: parsed.length, ready: commit ? 0 : good.length, created, updated, failed: errors.length, errors: errors.slice(0, 200) };
};

export const standardCounts = async () => {
  const rows = await AcademicStandard.aggregate([{ $group: { _id: '$framework', count: { $sum: 1 } } }]);
  return Object.fromEntries(LIBRARY_FRAMEWORKS.map((framework) => [framework, rows.find((row) => row._id === framework)?.count ?? 0]));
};
