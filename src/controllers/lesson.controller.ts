import { lessonAudience, visibleClassIds, selectedStudentIds } from "../services/access.service";
import mongoose from "mongoose";
import AppError from "../errors/AppError";
import { Class } from "../models/class.model";
import { Lesson } from "../models/lesson.model";
import { Homework } from "../models/homework.model";
import { StuAssignToClass } from "../models/stuAssignToClass.model";
import { User } from "../models/user.model";
import { createNotification } from "../sockets/notification.service";
import catchAsync from "../utils/catchAsync";
import { uploadToCloudinary } from "../utils/cloudinary";
import sendResponse from "../utils/sendResponse";

const text = (value: unknown, max: number) => String(value ?? "").trim().slice(0, max);

const parseLessonDate = (value: unknown): Date | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) throw new AppError(400, "Invalid lesson date");
  return date;
};

/** Old lessons have no lessonDate: they show (and sort by) their created date. */
export const presentLesson = (row: any) => {
  const data = typeof row?.toObject === "function" ? row.toObject() : { ...row };
  data.lessonDate = data.lessonDate ?? data.created_at;
  data.standard = data.standard ?? "";
  data.summary = data.summary ?? "";
  return data;
};

const lessonTime = (row: any) => new Date(row?.lessonDate ?? row?.created_at ?? 0).getTime();
/** Newest lesson day first. */
export const sortLessons = (rows: any[]) => rows.map(presentLesson).sort((a, b) => lessonTime(b) - lessonTime(a));

const populated = (query: any) => query
  .populate({ path: "studentId", select: "username email role type" })
  .populate({ path: "teacherId", select: "username email role type" })
  .populate({ path: "classId", select: "subject grade" })
  .sort({ lessonDate: -1, created_at: -1 });

const archivedFilter = (value: unknown) =>
  value === "true" ? { isArchived: true } : value === "false" ? { isArchived: { $ne: true } } : {};

const createLesson = catchAsync(async (req, res) => {
  try {
    const { _id: userId } = req.user as any;
    const { studentId, classId } = req.body;
    const title = text(req.body.title, 300);
    const objective = text(req.body.objective, 5000);
    const summary = text(req.body.summary, 20000);
    const standard = text(req.body.standard, 2000);
    const note = text(req.body.note, 20000);
    if (!title) throw new AppError(400, "Enter a lesson title");
    if (!objective && !summary && !note) throw new AppError(400, "Enter a learning objective or a lesson summary");
    const lessonDate = parseLessonDate(req.body.lessonDate) ?? new Date();

    const teacher = await User.findById(userId);
    if (!teacher) {
      throw new AppError(400, "Teacher not found");
    }

    if (studentId) {
      const student = await User.findById(studentId);
      if (!student) {
        throw new AppError(400, "Student not found");
      }
    }

    const classInfo = await Class.findById(classId);
    if (!classInfo) {
      throw new AppError(400, "Class not found");
    }

    let document = { public_id: "", url: "" };
    if (req.file) {
      const uploadResult = await uploadToCloudinary(req.file.path);
      if (!uploadResult) throw new AppError(502, "Lesson attachment upload failed. Please retry.");
      if (uploadResult) {
        document = {
          public_id: uploadResult.public_id,
          url: uploadResult.secure_url,
        };
      }
    }

    const result = await Lesson.create({
      ...req.body,
      title,
      objective,
      summary,
      standard,
      note,
      lessonDate,
      teacherId: userId,
      studentId,
      classId,
      document,
    });

    // 👉 CASE 1: specific student
    if (studentId) {
      await createNotification({
        to: new mongoose.Types.ObjectId(studentId),
        message: `New lesson assigned: ${title} in ${classInfo.grade} ${classInfo.subject}`,
        type: "lesson",
        id: result._id as any,
      });
    } else {
      // 👉 CASE 2: all class students
      const assignedStudents = await StuAssignToClass.find({
        classId: classId,
      });

      await Promise.all(
        assignedStudents.map((student) =>
          createNotification({
            to: new mongoose.Types.ObjectId(student.studentId as any),
            message: `New lesson assigned: ${title} in ${classInfo.grade} ${classInfo.subject}`,
            type: "lesson",
            id: result._id as any,
          }),
        ),
      );
    }

    const adminUsers = await User.findOne({ role: "admin" });

    if (adminUsers) await createNotification({
      to: new mongoose.Types.ObjectId(adminUsers._id as any),
      message: `New lesson created: ${title} in ${classInfo.grade} ${classInfo.subject}`,
      type: "lesson",
      id: result._id as any,
    });

    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Lesson created successfully",
      data: result,
    });
  } catch (error) {
    throw error;
  }
});

const getLessonsByTeacher = catchAsync(async (req, res) => {
  try {
    const { _id: teacherId } = req.user as any;

    const teacher = await User.findById(teacherId);
    if (!teacher) {
      throw new AppError(400, "Teacher not found");
    }

    const result = sortLessons(await populated(Lesson.find({ teacherId, ...archivedFilter(req.query?.archived) })));

    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Lessons fetched successfully",
      data: result,
    });
  } catch (error) {
    throw error instanceof AppError ? error : new AppError(500, String((error as any)?.message ?? error));
  }
});

const getLessonsByStudent = catchAsync(async (req, res) => {
  try {
    const { _id: studentId } = req.user as any;

    const student = await User.findById(studentId);
    if (!student) {
      throw new AppError(400, "Student not found");
    }

    const studentClasses = await StuAssignToClass.find({ studentId });
    const classIds = studentClasses.map((item) => item.classId);

    const result = sortLessons(await populated(Lesson.find({
      $or: [
        { studentId },
        { classId: { $in: classIds }, studentId: { $exists: false } },
        { classId: { $in: classIds }, studentId: null },
      ],
      ...archivedFilter(req.query?.archived),
    })));

    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Lessons fetched successfully",
      data: result,
    });
  } catch (error) {
    throw error instanceof AppError ? error : new AppError(500, String((error as any)?.message ?? error));
  }
});

const getAllLessons = catchAsync(async (req, res) => {
  try {
    const result = sortLessons(await populated(Lesson.find({ classId: { $in: await visibleClassIds(req.user) }, ...await lessonAudience(req.user), ...archivedFilter(req.query?.archived) })));

    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Lessons fetched successfully",
      data: result,
    });
  } catch (error) {
    throw error instanceof AppError ? error : new AppError(500, String((error as any)?.message ?? error));
  }
});

const getSingleLesson = catchAsync(async (req, res) => {
  try {
    const { lessonId } = req.params;

    const found = await Lesson.findById(lessonId)
      .populate({
        path: "studentId",
        select: "username email role type",
      })
      .populate({
        path: "teacherId",
        select: "username email role type",
      })
      .populate({
        path: "classId",
        select: "subject grade",
      });
    const result = found ? presentLesson(found) : found;

    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Lesson fetched successfully",
      data: result,
    });
  } catch (error) {
    throw error instanceof AppError ? error : new AppError(500, String((error as any)?.message ?? error));
  }
});

const updateLesson = catchAsync(async (req, res) => {
  try {
    const { lessonId } = req.params;
    const { studentId, classId } = req.body;

    const lesson = await Lesson.findById(lessonId);
    if (!lesson) {
      throw new AppError(400, "Lesson not found");
    }

    if (studentId) {
      const student = await User.findById(studentId);
      if (!student) {
        throw new AppError(400, "Student not found");
      }
    }

    const isExistingClass = await Class.findById(classId);
    if (!isExistingClass) {
      throw new AppError(400, "Class not found");
    }

    let document = lesson.document;
    if (req.file) {
      const uploadResult = await uploadToCloudinary(req.file.path);
      if (!uploadResult) throw new AppError(502, "Attachment upload failed. The previous file has been kept.");
      document = { public_id: uploadResult.public_id, url: uploadResult.secure_url };
    }
    if (req.body.removeDocument === true || req.body.removeDocument === "true") {
      if (req.file) throw new AppError(400, "Choose a replacement file or remove the current file");
      document = { public_id: "", url: "" };
    }

    const updates: Record<string, any> = { studentId, document, classId };
    if ("title" in req.body) updates.title = text(req.body.title, 300);
    if ("objective" in req.body) updates.objective = text(req.body.objective, 5000);
    if ("summary" in req.body) updates.summary = text(req.body.summary, 20000);
    if ("standard" in req.body) updates.standard = text(req.body.standard, 2000);
    if ("note" in req.body) updates.note = text(req.body.note, 20000);
    if ("lessonDate" in req.body) updates.lessonDate = parseLessonDate(req.body.lessonDate) ?? lesson.lessonDate ?? (lesson as any).created_at;
    if ("title" in updates && !updates.title) throw new AppError(400, "Enter a lesson title");
    const next = { objective: lesson.objective, summary: lesson.summary, note: lesson.note, ...updates };
    if (!text(next.objective, 5000) && !text(next.summary, 20000) && !text(next.note, 20000)) {
      throw new AppError(400, "Enter a learning objective or a lesson summary");
    }
    Object.keys(updates).forEach(key => updates[key] === undefined && delete updates[key]);

    // Archive state, assignments, homework and resources linked to the lesson are untouched.
    const updatedLesson = await Lesson.findByIdAndUpdate(lessonId, updates, { new: true });

    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Lesson updated successfully",
      data: updatedLesson ? presentLesson(updatedLesson) : updatedLesson,
    });
  } catch (error) {
    throw error instanceof AppError ? error : new AppError(500, String((error as any)?.message ?? error));
  }
});

const deleteLesson = catchAsync(async (req, res) => {
  try {
    const { lessonId } = req.params;

    const lesson = await Lesson.findById(lessonId);
    if (!lesson) {
      throw new AppError(400, "Lesson not found");
    }

    const deletedLesson = await Lesson.findByIdAndDelete(lessonId);
    if (!deletedLesson) {
      throw new AppError(404, "Lesson not found");
    }
    // Assignments and homework stay; they just lose the link to the deleted lesson.
    await Homework.updateMany({ lessonId }, { $unset: { lessonId: 1 } });

    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Lesson deleted successfully",
      data: null,
    });
  } catch (error) {
    throw error instanceof AppError ? error : new AppError(500, String((error as any)?.message ?? error));
  }
});

const getLessonsByClass = catchAsync(async (req, res) => {
  try {
    const { classId } = req.params;

    const audience = req.user?.type === 'parent'
      ? { $or: [{ studentId: { $in: await selectedStudentIds(req.user, req.query.childId, classId) } }, { studentId: null }] }
      : await lessonAudience(req.user);
    const result = sortLessons(await populated(Lesson.find({ classId, ...audience, ...archivedFilter(req.query?.archived) })));

    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Class Lessons fetched successfully",
      data: result,
    });
  } catch (error) {
    throw error;
  }
});

const updateLessonStatus = catchAsync(async (req, res) => {
  try {
    const { lessonId } = req.params;

    const lesson = await Lesson.findById(lessonId);
    if (!lesson) {
      throw new AppError(400, "Lesson not found");
    }

    // `archived: true|false` sets the state; without it the state toggles
    // (older app versions). Only the lesson's flag changes: its assignments,
    // homework, assessments and files are never touched, so restoring brings
    // everything back as it was.
    const wanted = req.body?.archived;
    const explicit = wanted === true || wanted === false || wanted === "true" || wanted === "false";
    const updatedLesson = await Lesson.findByIdAndUpdate(
      lessonId,
      explicit
        ? { $set: { isArchived: wanted === true || wanted === "true" } }
        : [
            {
              $set: {
                isArchived: { $not: ["$isArchived"] },
              },
            },
          ],
      { new: true },
    );

    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: updatedLesson!.isArchived
        ? "Lesson archived. Its assignments, homework, assessments and resources are kept."
        : "Lesson restored.",
      data: updatedLesson ? presentLesson(updatedLesson) : updatedLesson,
    });
  } catch (error) {
    throw error instanceof AppError ? error : new AppError(500, String((error as any)?.message ?? error));
  }
});

const getArchivedLessons = catchAsync(async (req, res) => {
  try {
    const result = sortLessons(await populated(Lesson.find({ isArchived: true, classId: { $in: await visibleClassIds(req.user) }, ...await lessonAudience(req.user) })));

    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Archived Lessons fetched successfully",
      data: result,
    });
  } catch (error) {
    throw error instanceof AppError ? error : new AppError(500, String((error as any)?.message ?? error));
  }
});

const getLessonsByStudentId = catchAsync(async (req, res) => {
  try {
    const { studentId } = req.params;

    const classIds = await StuAssignToClass.find({ studentId }).distinct("classId");
    const result = sortLessons(await populated(Lesson.find({ classId: { $in: classIds }, $or: [{ studentId }, { studentId: null }], ...archivedFilter(req.query?.archived) })));

    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Student Lessons fetched successfully",
      data: result,
    });
  } catch (error) {
    throw error instanceof AppError ? error : new AppError(500, String((error as any)?.message ?? error));
  }
});

const lessonController = {
  createLesson,
  getLessonsByTeacher,
  getLessonsByStudent,
  getAllLessons,
  getSingleLesson,
  updateLesson,
  deleteLesson,
  getLessonsByClass,
  updateLessonStatus,
  getArchivedLessons,
  getLessonsByStudentId,
};

export default lessonController;
