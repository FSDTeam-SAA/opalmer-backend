import { visibleClassIds } from "../services/access.service";
import { Request, Response } from "express";
import mongoose, { PipelineStage, Types } from "mongoose";
import AppError from "../errors/AppError";
import { Class } from "../models/class.model";
import { Quiz } from "../models/quiz.model";
import { QuizResult } from "../models/quizResult.model";
import { StuAssignToClass } from "../models/stuAssignToClass.model";
import { User } from "../models/user.model";
import { createNotification } from "../sockets/notification.service";
import catchAsync from "../utils/catchAsync";
import { deliverFiles, uploadToCloudinary } from "../utils/cloudinary";
import {
  MAX_ATTACHMENTS,
  mergeAttachments,
  parseIdList,
  uploadAttachments,
  uploadedFiles,
} from "../services/resourceContent.service";
import { parseResultsMode } from "../services/assessment.service";

// Shared aggregation that attaches `questionCount` (size of the matching
// QuizQA.questions array) to every quiz returned by a list endpoint. Keeps
// the question-count source of truth in one place and avoids N+1 lookups
// from the client.
const withQuestionCount = (
  match: PipelineStage.Match["$match"],
): PipelineStage[] => [
  { $match: match },
  { $sort: { created_at: -1 } },
  {
    $lookup: {
      from: "quizqas",
      localField: "_id",
      foreignField: "quizId",
      as: "qa",
    },
  },
  {
    $lookup: {
      from: "users",
      localField: "teacherId",
      foreignField: "_id",
      as: "teacher",
      pipeline: [{ $project: { username: 1, Id: 1, avatar: 1, type: 1 } }],
    },
  },
  {
    $addFields: {
      questionCount: {
        $size: {
          $ifNull: [{ $arrayElemAt: ["$qa.questions", 0] }, []],
        },
      },
      teacher: { $arrayElemAt: ["$teacher", 0] },
      // Quizzes created before resultsMode existed behave as teacher_review.
      resultsMode: { $ifNull: ["$resultsMode", "teacher_review"] },
    },
  },
  { $project: { qa: 0 } },
];

const escapeRegex = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const getAuthorizedStudentId = (req: Request) => {
  const requester = req.user as any;
  const targetStudentId = req.params.studentId;

  if (!targetStudentId || !Types.ObjectId.isValid(targetStudentId)) {
    throw new AppError(400, "Valid studentId is required");
  }

  if (
    requester?.type === "student" &&
    requester?._id?.toString() !== targetStudentId
  ) {
    throw new AppError(
      403,
      "Students can only access assessments assigned to their own account",
    );
  }

  return targetStudentId;
};

// Cover image (`image`) and attachments (`attachments`) arrive as multipart fields.
const coverFile = (req: Request) => req.file ?? uploadedFiles(req, "image")[0];

// Signed download URLs for raw files (PDF/Word) are added to the response only.
const withAttachmentUrls = <T>(value: T): T => deliverFiles(value);

// Create a new quiz
export const createQuiz = catchAsync(async (req: Request, res: Response) => {
  const { teacherId, classId, title, description, time } = req.body;
  const resultsMode = parseResultsMode(req.body.resultsMode);

  let imageUrl = "";
  const cover = coverFile(req);
  if (cover) {
    const result = await uploadToCloudinary(cover.path);
    if (result) imageUrl = result.secure_url;
  }

  const attachmentFiles = uploadedFiles(req, "attachments");
  if (attachmentFiles.length > MAX_ATTACHMENTS) {
    throw new AppError(400, `Attach at most ${MAX_ATTACHMENTS} files`);
  }
  const attachments = await uploadAttachments(attachmentFiles);

  const newQuiz = await Quiz.create({
    teacherId,
    classId,
    title,
    description,
    image: imageUrl,
    time,
    attachments,
    ...(resultsMode ? { resultsMode } : {}),
  });

  // =========================
  // 1. Get all students of this class
  // =========================
  const students = await StuAssignToClass.find({ classId });

  // =========================
  // 2. Send notification to each student
  // =========================
  const notifications = students.map((stu) =>
    createNotification({
      to: new mongoose.Types.ObjectId(stu.studentId),
      message: `New assessment added: ${title}`,
      type: "quiz",
      id: newQuiz._id,
      classId: newQuiz.classId,
      studentId: stu.studentId,
    }),
  );

  await Promise.all(notifications);

  // =========================
  // 3. Optional: Admin notification (keep if needed)
  // =========================
  const adminUsers = await User.findOne({ role: "admin" });

  if (adminUsers) {
    await createNotification({
      to: new mongoose.Types.ObjectId(adminUsers._id as any),
      message: `New assessment created: ${title}`,
      type: "quiz",
      id: newQuiz._id,
    });
  }

  res.status(201).json({
    success: true,
    message: "Assessment created successfully",
    data: withAttachmentUrls(newQuiz),
  });
});

// Edit/update a quiz
export const updateQuiz = catchAsync(async (req: Request, res: Response) => {
  const { quizId } = req.params;
  const updates: any = { ...req.body };
  const resultsMode = parseResultsMode(req.body.resultsMode);
  if (resultsMode) updates.resultsMode = resultsMode; else delete updates.resultsMode;

  // Attachments change only through uploads and `removeAttachments`
  // (public_id or url list), never by overwriting the array from the body.
  delete updates.attachments;
  delete updates.removeAttachments;
  const removeAttachments = parseIdList(req.body.removeAttachments);
  const attachmentFiles = uploadedFiles(req, "attachments");
  if (removeAttachments.length || attachmentFiles.length) {
    const current = await Quiz.findById(quizId).select("attachments").lean();
    if (!current) throw new AppError(404, "Assessment not found");
    // Check the limit before uploading anything.
    mergeAttachments(current.attachments, removeAttachments, attachmentFiles.map(() => ({ url: "", public_id: "", filename: "", mimeType: "" })));
    const added = await uploadAttachments(attachmentFiles);
    updates.attachments = mergeAttachments(current.attachments, removeAttachments, added);
  }

  // Handle image upload if file exists
  const cover = coverFile(req);
  if (cover) {
    const result = await uploadToCloudinary(cover.path);
    if (result) updates.image = result.secure_url;
  }

  const updatedQuiz = await Quiz.findByIdAndUpdate(quizId, updates, {
    new: true,
  });

  if (!updatedQuiz) throw new AppError(404, "Assessment not found");

  res.status(200).json({
    success: true,
    message: "Assessment updated successfully",
    data: withAttachmentUrls(updatedQuiz),
  });
});

// Get all quizzes
export const getAllQuizzes = catchAsync(
  async (req: Request, res: Response) => {
    const quizzes = await Quiz.aggregate(withQuestionCount({ classId: { $in: await visibleClassIds(req.user) } }));
    res.status(200).json({
      success: true,
      data: withAttachmentUrls(quizzes),
    });
  },
);

// Get quizzes by classId
export const getQuizzesByClass = catchAsync(
  async (req: Request, res: Response) => {
    const { classId } = req.params;
    const quizzes = await Quiz.aggregate(
      withQuestionCount({ classId: new Types.ObjectId(classId) }),
    );

    res.status(200).json({
      success: true,
      data: withAttachmentUrls(quizzes),
    });
  },
);

// Delete a quiz
export const deleteQuiz = catchAsync(async (req: Request, res: Response) => {
  const { quizId } = req.params;
  const deletedQuiz = await Quiz.findByIdAndDelete(quizId);

  if (!deletedQuiz) throw new AppError(404, "Assessment not found");

  res.status(200).json({
    success: true,
    message: "Assessment deleted successfully",
  });
});

// Get quizzes by teacherId
export const getQuizzesByTeacher = catchAsync(
  async (req: Request, res: Response) => {
    const { teacherId } = req.params;

    const quizzes = await Quiz.aggregate(
      withQuestionCount({ teacherId: new Types.ObjectId(teacherId) }),
    );

    res.status(200).json({
      success: true,
      data: withAttachmentUrls(quizzes),
    });
  },
);

export const getQuizzesForStudent = catchAsync(
  async (req: Request, res: Response) => {
    const studentId = getAuthorizedStudentId(req);
    const subjectQuery = req.query.subject?.toString().trim();

    const student = await User.findById(studentId).select(
      "username email gradeLevel schoolId type",
    );

    if (!student || student.type !== "student") {
      throw new AppError(404, "Student not found");
    }

    if (!student.schoolId || student.gradeLevel === undefined) {
      return res.status(200).json({
        success: true,
        message: "Student assessments fetched successfully",
        data: {
          student,
          filters: {
            schoolId: student.schoolId ?? null,
            gradeLevel: student.gradeLevel ?? null,
            subject: subjectQuery || null,
          },
          quizzes: [],
        },
      });
    }

    const schoolTeacherIds = (await User.find({
      type: "teacher",
      schoolId: student.schoolId,
      isActive: true,
    }).distinct("_id")) as Types.ObjectId[];

    if (!schoolTeacherIds.length) {
      return res.status(200).json({
        success: true,
        message: "Student assessments fetched successfully",
        data: {
          student,
          filters: {
            schoolId: student.schoolId,
            gradeLevel: student.gradeLevel,
            subject: subjectQuery || null,
          },
          quizzes: [],
        },
      });
    }

    const assignedClassIds = (await StuAssignToClass.find({
      studentId: new Types.ObjectId(studentId),
    }).distinct("classId")) as Types.ObjectId[];

    const classFilter: Record<string, any> = {
      grade: student.gradeLevel,
      teacherId: { $in: schoolTeacherIds },
    };

    classFilter._id = { $in: assignedClassIds };

    if (subjectQuery) {
      classFilter.subject = {
        $regex: escapeRegex(subjectQuery),
        $options: "i",
      };
    }

    const allowedClasses = await Class.find(classFilter).select(
      "_id grade subject section schedule teacherId",
    );

    if (!allowedClasses.length) {
      return res.status(200).json({
        success: true,
        message: "Student assessments fetched successfully",
        data: {
          student,
          filters: {
            schoolId: student.schoolId,
            gradeLevel: student.gradeLevel,
            subject: subjectQuery || null,
          },
          quizzes: [],
        },
      });
    }

    const allowedClassIds = allowedClasses.map((classItem) => classItem._id);
    const classById = new Map(
      allowedClasses.map((classItem) => [classItem._id.toString(), classItem]),
    );

    const quizzes = await Quiz.aggregate([
      {
        $match: {
          status: "published",
          classId: { $in: allowedClassIds },
          teacherId: { $in: schoolTeacherIds },
        },
      },
      { $sort: { created_at: -1 } },
      {
        $lookup: {
          from: "quizqas",
          localField: "_id",
          foreignField: "quizId",
          as: "qa",
        },
      },
      {
        $lookup: {
          from: "users",
          localField: "teacherId",
          foreignField: "_id",
          as: "teacher",
          pipeline: [{ $project: { username: 1, Id: 1, avatar: 1, type: 1 } }],
        },
      },
      {
        $addFields: {
          questionCount: {
            $size: {
              $ifNull: [{ $arrayElemAt: ["$qa.questions", 0] }, []],
            },
          },
          teacher: { $arrayElemAt: ["$teacher", 0] },
          resultsMode: { $ifNull: ["$resultsMode", "teacher_review"] },
        },
      },
      { $project: { qa: 0 } },
    ]);

    const attempts = await QuizResult.find({ studentId, quizId: { $in: quizzes.map((quiz: any) => quiz._id) } })
      .select("quizId progress.status").lean();
    const attemptStatus = new Map(attempts.map(attempt => [String(attempt.quizId), attempt.progress?.status]));
    const data = quizzes.map((quiz: any) => {
      const classData = classById.get(quiz.classId.toString());
      return {
        ...quiz,
        resultStatus: attemptStatus.get(String(quiz._id)) ?? "not_started",
        class: classData
          ? {
              _id: classData._id,
              grade: classData.grade,
              subject: classData.subject,
              section: classData.section,
              schedule: classData.schedule,
            }
          : null,
      };
    });

    return res.status(200).json({
      success: true,
      message: "Student assessments fetched successfully",
      data: {
        student,
        filters: {
          schoolId: student.schoolId,
          gradeLevel: student.gradeLevel,
          subject: subjectQuery || null,
        },
        quizzes: withAttachmentUrls(data),
      },
    });
  },
);
