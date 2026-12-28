import httpStatus from "http-status";
import AppError from "../errors/AppError";
import { Class } from "../models/class.model";
import { Homework } from "../models/homework.model";
import { Lesson } from "../models/lesson.model";
import { Quiz } from "../models/quiz.model";
import { QuizResult } from "../models/quizResult.model";
import { StuAssignToClass } from "../models/stuAssignToClass.model";
import { Submission } from "../models/submission.model";
import { assertUser, deny, objectId, sameId } from "../services/access.service";
import { assignmentPercentage, gradeBand } from "../services/gradeAverage.service";
import catchAsync from "../utils/catchAsync";
import sendResponse from "../utils/sendResponse";

/**
 * "All Grades" for students and parents (client: one table of every graded
 * piece of work with a lesson selection). One row per assignment, homework
 * and assessment of the student's classes, with its score, percent and status.
 * Scores are only shown once the teacher released them.
 */

export type AllGradeKind = "assignment" | "homework" | "assessment";
export type AllGradeStatus = "graded" | "submitted" | "missing" | "not_started";

export interface AllGradeRow {
  itemId: string;
  kind: AllGradeKind;
  title: string;
  classId: string;
  subject: string | null;
  lesson: { _id: string; title: string; lessonDate: Date | null } | null;
  date: Date | null;
  dueDate: Date | null;
  score: number | null;
  pointsPossible: number | null;
  percentage: number | null;
  band: string;
  status: AllGradeStatus;
  late: boolean;
}

const idOf = (value: any): string => String(value?._id ?? value ?? "");
const dateOf = (value: any): Date | null => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export const homeworkKind = (value: unknown): "assignment" | "homework" => (value === "homework" ? "homework" : "assignment");

const lessonOf = (value: any): AllGradeRow["lesson"] =>
  value && typeof value === "object" && value.title
    ? { _id: idOf(value), title: String(value.title), lessonDate: dateOf(value.lessonDate) }
    : null;

/** Builds the table rows; pure so it can be tested without a database. */
export const buildAllGradeRows = (input: {
  classes: any[];
  homework: any[];
  submissions: any[];
  quizzes: any[];
  results: any[];
  now?: Date;
}): AllGradeRow[] => {
  const now = input.now ?? new Date();
  const subjectById = new Map(input.classes.map((cls) => [idOf(cls), cls.subject ?? cls.className ?? cls.name ?? null]));
  const submissionByHomework = new Map(input.submissions.map((row) => [idOf(row.homeworkId), row]));
  const resultByQuiz = new Map(input.results.map((row) => [idOf(row.quizId), row]));
  const rows: AllGradeRow[] = [];

  for (const hw of input.homework) {
    const submission: any = submissionByHomework.get(idOf(hw));
    const due = dateOf(hw.dueDate);
    const points = Number(hw.pointsPossible) > 0 ? Number(hw.pointsPossible) : 100;
    const handedIn = submission && submission.status !== "draft";
    const released = submission?.status === "released";
    const percentage = released ? assignmentPercentage(submission.score, points) : null;
    let status: AllGradeStatus;
    if (released && percentage !== null) status = "graded";
    else if (handedIn) status = "submitted";
    else if (due && due < now) status = "missing";
    else status = "not_started";
    const submittedAt = dateOf(submission?.submittedAt);
    rows.push({
      itemId: idOf(hw),
      kind: homeworkKind(hw.kind),
      title: String(hw.title ?? ""),
      classId: idOf(hw.classId),
      subject: subjectById.get(idOf(hw.classId)) ?? null,
      lesson: lessonOf(hw.lessonId),
      date: dateOf(hw.assignedDate) ?? dateOf(hw.created_at),
      dueDate: due,
      score: status === "graded" ? Number(submission.score) : null,
      pointsPossible: points,
      percentage: status === "graded" ? percentage : null,
      band: status === "graded" ? gradeBand(percentage) : status === "missing" ? "missing" : "none",
      status,
      late: Boolean(submission?.late) || Boolean(due && submittedAt && submittedAt > due) || status === "missing",
    });
  }

  for (const quiz of input.quizzes) {
    const result: any = resultByQuiz.get(idOf(quiz));
    const completed = result?.progress?.status === "completed";
    const released = completed && result?.gradeStatus === "released";
    const raw = Number(result?.percentage);
    const percentage = released && Number.isFinite(raw) && raw >= 0 && raw <= 100 ? Math.round(raw) : null;
    const status: AllGradeStatus = percentage !== null ? "graded" : completed ? "submitted" : "not_started";
    rows.push({
      itemId: idOf(quiz),
      kind: "assessment",
      title: String(quiz.title ?? ""),
      classId: idOf(quiz.classId),
      subject: subjectById.get(idOf(quiz.classId)) ?? null,
      lesson: lessonOf(quiz.lessonId),
      date: dateOf(quiz.created_at),
      dueDate: null,
      score: status === "graded" && typeof result?.score === "number" ? result.score : null,
      pointsPossible: status === "graded" ? Number(result?.progress?.totalQuestions) || null : null,
      percentage,
      band: status === "graded" ? gradeBand(percentage) : "none",
      status,
      late: false,
    });
  }

  return rows.sort((a, b) => (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0));
};

export const summarizeAllGrades = (rows: AllGradeRow[]) => {
  const graded = rows.filter((row) => row.percentage !== null);
  const average = graded.length
    ? Math.round(graded.reduce((sum, row) => sum + (row.percentage ?? 0), 0) / graded.length)
    : null;
  return {
    average,
    band: average === null ? "none" : gradeBand(average),
    total: rows.length,
    graded: graded.length,
    submitted: rows.filter((row) => row.status === "submitted").length,
    missing: rows.filter((row) => row.status === "missing").length,
  };
};

const KINDS = ["assignment", "homework", "assessment"];

/**
 * GET /all-grades?studentId=&classId=&lessonId=&kind=
 * A student sees only themselves; a parent only a linked child.
 */
export const getAllGrades = catchAsync(async (req, res) => {
  const actor = req.user as any;
  if (!["student", "parent"].includes(actor?.type)) deny("All Grades is for students and parents");
  const requested = req.query.studentId ?? req.query.childId;
  const studentId =
    actor.type === "student" && requested === undefined ? String(actor._id) : objectId(String(requested ?? ""), "studentId");
  if (actor.type === "parent" && sameId(actor, studentId)) deny("Choose one of your students");
  const target: any = await assertUser(actor, studentId);
  if (target.type !== "student") throw new AppError(httpStatus.BAD_REQUEST, "Grades are only kept for students");

  const enrolled = (await StuAssignToClass.find({ studentId }).distinct("classId")).map(String);
  const classFilter = req.query.classId ? objectId(String(req.query.classId), "classId") : null;
  if (classFilter && !enrolled.includes(classFilter)) deny("Class enrollment required");
  const classIds = classFilter ? [classFilter] : enrolled;
  const lessonFilter = req.query.lessonId ? objectId(String(req.query.lessonId), "lessonId") : null;
  const kind = typeof req.query.kind === "string" && KINDS.includes(req.query.kind) ? req.query.kind : null;

  const classes = await Class.find({ _id: { $in: enrolled } }).select("subject grade section").lean();

  const homeworkFilter: Record<string, any> = {
    classId: { $in: classIds },
    status: { $ne: "draft" },
    $or: [{ studentIds: { $size: 0 } }, { studentIds: { $exists: false } }, { studentIds: studentId }],
  };
  if (lessonFilter) homeworkFilter.lessonId = lessonFilter;
  if (kind === "homework") homeworkFilter.kind = "homework";
  if (kind === "assignment") homeworkFilter.kind = { $ne: "homework" };
  const homework: any[] =
    kind === "assessment"
      ? []
      : await Homework.find(homeworkFilter)
          .select("_id classId title kind lessonId assignedDate dueDate created_at pointsPossible")
          .lean();

  // Assessments are not tied to a lesson, so a lesson selection shows only
  // that lesson's assignments and homework.
  const quizzes: any[] =
    (kind && kind !== "assessment") || lessonFilter
      ? []
      : await Quiz.find({ classId: { $in: classIds }, status: "published" }).select("_id classId title created_at").lean();

  // Lessons are looked up by hand (no populate) so this works before and
  // after the lessonId field exists on every homework row.
  const lessonIds = [...new Set(homework.map((hw) => idOf(hw.lessonId)).filter((id) => id && id !== "undefined"))];
  const lessonRows: any[] = lessonIds.length
    ? await Lesson.find({ _id: { $in: lessonIds } }).select("title lessonDate created_at").lean()
    : [];
  const lessonById = new Map(lessonRows.map((lesson) => [idOf(lesson), lesson]));
  for (const hw of homework) {
    const lesson: any = lessonById.get(idOf(hw.lessonId));
    hw.lessonId = lesson ? { _id: lesson._id, title: lesson.title, lessonDate: lesson.lessonDate ?? lesson.created_at } : null;
  }

  const [submissions, results] = await Promise.all([
    homework.length
      ? Submission.find({ homeworkId: { $in: homework.map((hw) => hw._id) }, studentId })
          .select("homeworkId status score late submittedAt")
          .lean()
      : [],
    quizzes.length
      ? QuizResult.find({ quizId: { $in: quizzes.map((quiz) => quiz._id) }, studentId })
          .select("quizId score percentage gradeStatus progress.status progress.totalQuestions")
          .lean()
      : [],
  ]);

  const rows = buildAllGradeRows({ classes, homework, submissions, quizzes, results });
  const lessons = [...new Map(rows.filter((row) => row.lesson).map((row) => [row.lesson!._id, row.lesson!])).values()].sort(
    (a, b) => (b.lessonDate?.getTime() ?? 0) - (a.lessonDate?.getTime() ?? 0),
  );

  return sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "All grades fetched successfully",
    data: {
      student: { _id: target._id, username: target.username },
      classes: classes.map((cls: any) => ({ _id: cls._id, subject: cls.subject, grade: cls.grade, section: cls.section })),
      lessons,
      rows,
      summary: summarizeAllGrades(rows),
    },
  });
});
