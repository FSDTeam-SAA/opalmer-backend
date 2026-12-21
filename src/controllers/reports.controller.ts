import { Types } from 'mongoose';
import catchAsync from '../utils/catchAsync';
import { assertClass, objectId } from '../services/access.service';
import { StuAssignToClass } from '../models/stuAssignToClass.model';
import { Attendance } from '../models/attendance.model';
import { averagesBy, collectGrades } from '../services/gradeAverage.service';
import { toCsv } from '../utils/csv';

export type ReportColumn = { key: string; label: string; kind?: 'assignment' | 'assessment' };

/** Builds the class report (same grade data as the teacher gradebook). */
export const buildClassReport = async (actor: any, classId: string) => {
  const cls: any = await assertClass(actor, objectId(classId, 'class ID'), true);
  const roster: any[] = await StuAssignToClass.find({ classId: cls._id }).populate('studentId', 'username Id').lean();
  const students = roster.map(row => row.studentId).filter(Boolean)
    .sort((a: any, b: any) => String(a.username ?? '').localeCompare(String(b.username ?? '')));
  const studentIds = students.map((student: any) => String(student._id));
  const { items, columns } = await collectGrades({ studentIds, classIds: [cls._id], staff: true });
  const graded = new Map(items.map(item => [`${item.studentId}:${item.itemId}`, item.percentage]));
  const averages = averagesBy(items, item => item.studentId);
  const attendance = studentIds.length ? await Attendance.aggregate([
    { $match: { classId: new Types.ObjectId(String(cls._id)), userId: { $in: studentIds.map(id => new Types.ObjectId(id)) } } },
    { $group: {
      _id: '$userId',
      total: { $sum: { $cond: [{ $eq: [{ $toLower: '$status' }, 'holiday'] }, 0, 1] } },
      present: { $sum: { $cond: [{ $in: [{ $toLower: '$status' }, ['present', 'late']] }, 1, 0] } },
    } },
  ]) : [];
  const attendanceBy = new Map(attendance.map((row: any) => [String(row._id), row.total ? Math.round(row.present / row.total * 100) : null]));

  const reportColumns: ReportColumn[] = [
    { key: 'studentId', label: 'Student ID' },
    { key: 'name', label: 'Name' },
    ...columns.map(column => ({ key: column.itemId, label: `${column.title} (%)`, kind: column.kind })),
    { key: 'average', label: 'Average (%)' },
    { key: 'attendance', label: 'Attendance (%)' },
  ];
  const rows = students.map((student: any) => {
    const id = String(student._id);
    const row: Record<string, any> = { _id: student._id, studentId: student.Id ?? '', name: student.username ?? '' };
    for (const column of columns) row[column.itemId] = graded.get(`${id}:${column.itemId}`) ?? null;
    row.average = averages.get(id)?.percentage ?? null;
    row.attendance = attendanceBy.get(id) ?? null;
    return row;
  });
  return { class: { _id: cls._id, subject: cls.subject, grade: cls.grade, section: cls.section }, columns: reportColumns, rows };
};

export const reportToCsv = (report: { columns: ReportColumn[]; rows: Record<string, any>[] }) =>
  toCsv(report.columns.map(column => column.label), report.rows.map(row => report.columns.map(column => row[column.key])));

/** GET /teacher-tools/reports/class/:classId[?format=csv] */
export const classReport = catchAsync(async (req, res) => {
  const report = await buildClassReport(req.user, String(req.params.classId));
  if (String(req.query.format ?? '').toLowerCase() === 'csv') {
    const slug = [report.class.subject, report.class.grade, report.class.section].filter(v => v !== undefined && v !== null && v !== '')
      .join('-').replace(/[^A-Za-z0-9-]+/g, '_').slice(0, 60) || 'class';
    const date = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="report-${slug}-${date}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    // BOM so Excel opens UTF-8 names correctly.
    res.status(200).send('\uFEFF' + reportToCsv(report));
    return;
  }
  res.json({ success: true, data: report });
});
