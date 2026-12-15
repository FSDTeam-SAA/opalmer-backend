import httpStatus from "http-status";
import AppError from "../errors/AppError";
import { Attendance } from "../models/attendance.model";
import { Behavior } from "../models/behavior.model";
import { Class } from "../models/class.model";
import { Homework } from "../models/homework.model";
import { ParentsChild } from "../models/parentsChild.model";
import { QuizResult } from "../models/quizResult.model";
import { StuAssignToClass } from "../models/stuAssignToClass.model";
import { Submission } from "../models/submission.model";
import { User } from "../models/user.model";
import { assertClass, deny, isAdministrator, objectId } from "../services/access.service";
import { averageOf, averagesBy, collectGrades, gradeBand, GradeColumn } from "../services/gradeAverage.service";
import catchAsync from "../utils/catchAsync";
import sendResponse from "../utils/sendResponse";

// Colors match the client's gradebook picture; apps read them from here.
export const GRADE_LEGEND = [
  { band: "excellent", label: "90–100", min: 90, max: 100, color: "#4AA678" },
  { band: "good", label: "80–89", min: 80, max: 89, color: "#3F99B4" },
  { band: "fair", label: "70–79", min: 70, max: 79, color: "#FEBD43" },
  { band: "low", label: "Below 70", min: 0, max: 69, color: "#E25C5C" },
  { band: "missing", label: "Missing", min: null, max: null, color: "#9E9E9E" },
];

type CellStatus = "graded" | "pending" | "missing" | "upcoming" | "not_assigned";
interface GradebookCell {
  percentage: number | null;
  band: string;
  status: CellStatus;
  /** Raw points (assignments) or correct answers (quizzes); null until graded. */
  score: number | null;
  /** false = graded but students and parents cannot see it yet. */
  released: boolean;
  /** Submission or quiz result to open; null when nothing was handed in. */
  resultId: string | null;
}

// One cell of the grid when nothing is graded yet.
export const ungradedStatus = (column: Pick<GradeColumn, "kind" | "date" | "studentIds">, studentId: string, attempted: boolean, now = new Date()): CellStatus => {
  if (column.kind === "assignment" && column.studentIds?.length && !column.studentIds.includes(studentId)) return "not_assigned";
  if (attempted) return "pending";
  if (column.kind === "assignment" && column.date && new Date(column.date) > now) return "upcoming";
  return "missing";
};

/** Teacher gradebook: students × assignments/assessments with colored scores. */
export const getClassGradebook = catchAsync(async (req, res) => {
  const actor = req.user as any;
  if (actor.type !== "teacher" && !isAdministrator(actor)) deny("The gradebook is for teachers and school staff");
  const cls: any = await assertClass(actor, req.params.classId);

  const roster = await StuAssignToClass.find({ classId: cls._id })
    .populate("studentId", "username Id avatar gradeLevel")
    .lean();
  const students = roster.map((row: any) => row.studentId).filter(Boolean);
  const studentIds = students.map((student: any) => String(student._id));

  const { items, columns } = await collectGrades({ studentIds, classIds: [cls._id], staff: true });
  const graded = new Map(items.map((item) => [`${item.studentId}:${item.itemId}`, item]));

  const assignmentIds = columns.filter((column) => column.kind === "assignment").map((column) => column.itemId);
  const assessmentIds = columns.filter((column) => column.kind === "assessment").map((column) => column.itemId);
  const [submissions, attempts] = await Promise.all([
    assignmentIds.length
      ? Submission.find({ homeworkId: { $in: assignmentIds }, studentId: { $in: studentIds }, status: { $ne: "draft" } }).select("_id homeworkId studentId").lean()
      : [],
    assessmentIds.length
      ? QuizResult.find({ quizId: { $in: assessmentIds }, studentId: { $in: studentIds } }).select("_id quizId studentId").lean()
      : [],
  ]);
  // key -> submission / quiz result ID, so a pending cell can open the work to grade.
  const attempted = new Map<string, string>([
    ...submissions.map((row: any): [string, string] => [`${row.studentId}:${row.homeworkId}`, String(row._id)]),
    ...attempts.map((row: any): [string, string] => [`${row.studentId}:${row.quizId}`, String(row._id)]),
  ]);

  const averages = averagesBy(items, (item) => item.studentId);
  const now = new Date();
  const rows = students
    .map((student: any) => {
      const id = String(student._id);
      const cells: Record<string, GradebookCell> = {};
      for (const column of columns) {
        const key = `${id}:${column.itemId}`;
        const item = graded.get(key);
        const status = item ? "graded" : ungradedStatus(column, id, attempted.has(key), now);
        cells[column.itemId] = {
          percentage: item?.percentage ?? null,
          band: item ? gradeBand(item.percentage) : status === "missing" ? "missing" : "none",
          status,
          score: item?.score ?? null,
          released: item?.released ?? false,
          resultId: item?.resultId ?? attempted.get(key) ?? null,
        };
      }
      const average = averages.get(id)?.percentage ?? null;
      return {
        _id: student._id,
        username: student.username,
        Id: student.Id,
        avatar: student.avatar,
        average,
        band: average === null ? "none" : gradeBand(average),
        missingCount: Object.values(cells).filter((cell) => cell.status === "missing").length,
        cells,
      };
    })
    .sort((a: any, b: any) => String(a.username ?? "").localeCompare(String(b.username ?? "")));

  return sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Gradebook fetched successfully",
    data: {
      class: { _id: cls._id, subject: cls.subject, grade: cls.grade, section: cls.section, period: cls.period ?? null },
      columns: columns.map(({ studentIds: _unused, ...column }) => column),
      students: rows,
      classAverage: averageOf(items),
      legend: GRADE_LEGEND,
    },
  });
});

/**
 * Parent one-screen summary (client: "when a parent logs in they should see
 * grades, behavior, message button and assignment button"). One call returns
 * every subject's average, recent behavior and open assignments for a child.
 */
export const getChildSummary = catchAsync(async (req, res) => {
  const actor = req.user as any;
  const childId = objectId(String(req.query.childId ?? req.query.studentId ?? ""), "childId");
  if (actor.type !== "parent" || !(await ParentsChild.exists({ parentId: actor._id, childId }))) {
    deny("You can only view your own child");
  }

  const child = await User.findById(childId).select("username Id avatar gradeLevel").lean();
  if (!child) throw new AppError(httpStatus.NOT_FOUND, "Child not found");

  const classIds = await StuAssignToClass.find({ studentId: childId }).distinct("classId");
  const classes: any[] = await Class.find({ _id: { $in: classIds } })
    .select("subject grade section teacherId")
    .populate("teacherId", "username avatar Id")
    .lean();

  const { items, columns } = await collectGrades({ studentIds: [childId], classIds });
  const byClass = averagesBy(items, (item) => item.classId);

  const attendance = await Attendance.aggregate([
    { $match: { userId: child._id, classId: { $in: classIds } } },
    { $group: {
      _id: "$classId",
      total: { $sum: { $cond: [{ $eq: [{ $toLower: "$status" }, "holiday"] }, 0, 1] } },
      present: { $sum: { $cond: [{ $in: [{ $toLower: "$status" }, ["present", "late"]] }, 1, 0] } },
    } },
  ]);
  const attendanceByClass = new Map(attendance.map((row: any) => [String(row._id), row]));

  const behaviors: any[] = await Behavior.find({ studentId: childId, parentVisible: { $ne: false } })
    .sort({ created_at: -1 })
    .limit(20)
    .populate("teacherId", "username")
    .lean();
  const classById = new Map(classes.map((cls) => [String(cls._id), cls]));

  // Open assignments: published, assigned to this child, not yet submitted.
  const assignmentColumns = columns.filter((column) =>
    column.kind === "assignment" && (!column.studentIds?.length || column.studentIds.includes(String(childId))));
  const submitted = new Set((await Submission.find({
    homeworkId: { $in: assignmentColumns.map((column) => column.itemId) },
    studentId: childId,
    status: { $ne: "draft" },
  }).distinct("homeworkId")).map(String));
  const now = new Date();
  const open = assignmentColumns.filter((column) => !submitted.has(column.itemId));
  const homeworkMeta = new Map((await Homework.find({ _id: { $in: open.map((column) => column.itemId) } })
    .select("standards dueDate").lean()).map((hw: any) => [String(hw._id), hw]));

  const subjects = classes.map((cls) => {
    const id = String(cls._id);
    const avg = byClass.get(id);
    const att: any = attendanceByClass.get(id);
    return {
      classId: cls._id,
      subject: cls.subject,
      grade: cls.grade,
      section: cls.section,
      teacher: cls.teacherId ? { _id: cls.teacherId._id, username: cls.teacherId.username, avatar: cls.teacherId.avatar } : null,
      average: avg?.percentage ?? null,
      band: avg ? gradeBand(avg.percentage) : "none",
      gradedCount: avg?.resultCount ?? 0,
      attendance: att ? { present: att.present, total: att.total, percentage: att.total ? Math.round((att.present / att.total) * 100) : null } : null,
      recentGrades: items
        .filter((item) => item.classId === id)
        .sort((a, b) => new Date(b.date ?? 0).getTime() - new Date(a.date ?? 0).getTime())
        .slice(0, 5)
        .map((item) => ({ itemId: item.itemId, kind: item.kind, title: item.title, percentage: item.percentage, band: gradeBand(item.percentage), date: item.date })),
    };
  }).sort((a, b) => String(a.subject).localeCompare(String(b.subject)));

  const overall = averageOf(items);
  return sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Child summary fetched successfully",
    data: {
      child,
      overall: { percentage: overall, band: overall === null ? "none" : gradeBand(overall) },
      subjects,
      behaviors: behaviors.slice(0, 5).map((behavior) => ({
        _id: behavior._id,
        code: behavior.code ?? null,
        codeLabel: behavior.codeLabel ?? null,
        message: behavior.message,
        state: behavior.state,
        severity: behavior.severity,
        created_at: behavior.created_at,
        subject: classById.get(String(behavior.classId))?.subject ?? null,
        teacherName: behavior.teacherId?.username ?? null,
      })),
      behaviorSummary: {
        total: behaviors.length,
        positive: behaviors.filter((behavior) => behavior.state === "positive").length,
        negative: behaviors.filter((behavior) => ["negative", "corrective"].includes(behavior.state)).length,
      },
      assignments: {
        open: open
          .sort((a, b) => new Date(a.date ?? 0).getTime() - new Date(b.date ?? 0).getTime())
          .slice(0, 10)
          .map((column) => {
            const meta: any = homeworkMeta.get(column.itemId);
            return {
              _id: column.itemId,
              classId: column.classId,
              subject: classById.get(column.classId)?.subject ?? null,
              title: column.title,
              dueDate: meta?.dueDate ?? null,
              standards: meta?.standards ?? [],
              late: Boolean(meta?.dueDate && new Date(meta.dueDate) < now),
            };
          }),
        openCount: open.length,
        lateCount: open.filter((column) => {
          const due = homeworkMeta.get(column.itemId)?.dueDate;
          return Boolean(due && new Date(due) < now);
        }).length,
      },
      legend: GRADE_LEGEND,
    },
  });
});
