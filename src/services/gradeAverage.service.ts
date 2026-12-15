import { Types } from 'mongoose';
import { Homework } from '../models/homework.model';
import { Submission } from '../models/submission.model';
import { Quiz } from '../models/quiz.model';
import { QuizResult } from '../models/quizResult.model';

// Client request: "the grades should average out", with assignments and
// homework in the same area. Every graded item counts toward one average per
// student per class. Weights are equal until the client decides otherwise;
// change them here (e.g. { assignment: 0.6, assessment: 0.4 }).
export const GRADE_WEIGHTS = { assignment: 1, assessment: 1 } as const;

export type GradeKind = keyof typeof GRADE_WEIGHTS;

export interface GradeItem {
  studentId: string;
  classId: string;
  itemId: string;
  resultId: string;
  kind: GradeKind;
  title: string;
  date?: Date;
  percentage: number;
  score?: number;
  pointsPossible?: number;
  totalQuestions?: number;
  /** Visible to the student and parents (staff also see reviewed grades). */
  released: boolean;
}

export interface GradeColumn {
  itemId: string;
  classId: string;
  kind: GradeKind;
  title: string;
  date?: Date;
  pointsPossible?: number;
  studentIds?: string[];
}

const ids = (values: unknown[]) => values.filter(Boolean).map(value => new Types.ObjectId(String(value)));

export const assignmentPercentage = (score: unknown, pointsPossible: unknown) => {
  const points = Number(pointsPossible) > 0 ? Number(pointsPossible) : 100;
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0) return null;
  return Math.min(100, Math.round((score / points) * 100));
};

// Staff see reviewed grades too; students and parents only see released ones.
export const collectGrades = async (options: { studentIds: unknown[]; classIds?: unknown[]; staff?: boolean }) => {
  const studentIds = ids(options.studentIds);
  if (!studentIds.length) return { items: [] as GradeItem[], columns: [] as GradeColumn[] };
  const classFilter = options.classIds ? { classId: { $in: ids(options.classIds) } } : {};

  const homework = await Homework.find({ ...classFilter, status: 'published', archived: { $ne: true } })
    .select('_id classId title dueDate created_at pointsPossible studentIds').lean();
  const quizzes = await Quiz.find({ ...classFilter, status: 'published' })
    .select('_id classId title created_at').lean();

  const columns: GradeColumn[] = [
    ...homework.map((hw: any) => ({
      itemId: String(hw._id), classId: String(hw.classId), kind: 'assignment' as const, title: hw.title,
      date: hw.dueDate ?? hw.created_at, pointsPossible: hw.pointsPossible ?? 100,
      studentIds: (hw.studentIds ?? []).map(String),
    })),
    ...quizzes.map((quiz: any) => ({
      itemId: String(quiz._id), classId: String(quiz.classId), kind: 'assessment' as const, title: quiz.title,
      date: quiz.created_at,
    })),
  ].sort((a, b) => new Date(a.date ?? 0).getTime() - new Date(b.date ?? 0).getTime());

  const homeworkById = new Map(homework.map((hw: any) => [String(hw._id), hw]));
  const quizById = new Map(quizzes.map((quiz: any) => [String(quiz._id), quiz]));

  const submissions = homework.length ? await Submission.find({
    homeworkId: { $in: homework.map((hw: any) => hw._id) },
    studentId: { $in: studentIds },
    status: { $in: options.staff ? ['reviewed', 'released'] : ['released'] },
  }).select('homeworkId studentId score status releasedAt reviewedAt updatedAt').lean() : [];

  const results = quizzes.length ? await QuizResult.find({
    quizId: { $in: quizzes.map((quiz: any) => quiz._id) },
    studentId: { $in: studentIds },
    'progress.status': 'completed',
    gradeStatus: { $in: options.staff ? ['reviewed', 'released'] : ['released'] },
  }).select('quizId studentId score percentage gradeStatus progress.totalQuestions updatedAt').lean() : [];

  const items: GradeItem[] = [];
  for (const submission of submissions as any[]) {
    const hw: any = homeworkById.get(String(submission.homeworkId));
    const percentage = assignmentPercentage(submission.score, hw?.pointsPossible);
    if (!hw || percentage === null) continue;
    items.push({
      studentId: String(submission.studentId), classId: String(hw.classId), itemId: String(hw._id),
      resultId: String(submission._id), kind: 'assignment', title: hw.title,
      date: submission.releasedAt ?? submission.reviewedAt ?? submission.updatedAt,
      percentage, score: submission.score, pointsPossible: hw.pointsPossible ?? 100,
      released: submission.status === 'released',
    });
  }
  for (const result of results as any[]) {
    const quiz: any = quizById.get(String(result.quizId));
    const percentage = Number(result.percentage);
    if (!quiz || !Number.isFinite(percentage) || percentage < 0 || percentage > 100) continue;
    items.push({
      studentId: String(result.studentId), classId: String(quiz.classId), itemId: String(quiz._id),
      resultId: String(result._id), kind: 'assessment', title: quiz.title, date: result.updatedAt,
      percentage: Math.round(percentage), score: result.score, totalQuestions: result.progress?.totalQuestions,
      released: result.gradeStatus === 'released',
    });
  }
  return { items, columns };
};

// Weighted mean of item percentages; null when nothing is graded yet.
export const averageOf = (items: Pick<GradeItem, 'kind' | 'percentage'>[]) => {
  let total = 0;
  let weight = 0;
  for (const item of items) {
    const w = GRADE_WEIGHTS[item.kind] ?? 1;
    total += item.percentage * w;
    weight += w;
  }
  return weight ? Math.round(total / weight) : null;
};

export const averagesBy = (items: GradeItem[], key: (item: GradeItem) => string) => {
  const groups = new Map<string, GradeItem[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  const result = new Map<string, { percentage: number; resultCount: number }>();
  for (const [group, list] of groups) result.set(group, { percentage: averageOf(list)!, resultCount: list.length });
  return result;
};

export const gradeBand = (percentage: number | null | undefined) => {
  if (percentage === null || percentage === undefined) return 'missing';
  if (percentage >= 90) return 'excellent';
  if (percentage >= 80) return 'good';
  if (percentage >= 70) return 'fair';
  return 'low';
};
