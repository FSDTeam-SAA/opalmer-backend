import { startAssessment, saveAssessment, parseResultsMode } from "../services/assessment.service";
import httpStatus from "http-status";
import { Types } from "mongoose";
import AppError from "../errors/AppError";
import { Class } from "../models/class.model";
import { ParentsChild } from "../models/parentsChild.model";
import { Quiz } from "../models/quiz.model";
import { QuizQA } from "../models/quizQA.model";
import { QuizResult } from "../models/quizResult.model";
import { StuAssignToClass } from "../models/stuAssignToClass.model";
import { User } from "../models/user.model";
import catchAsync from "../utils/catchAsync";
import { deliverFiles, uploadToCloudinary } from "../utils/cloudinary";
import {
  mergeAttachments,
  parseIdList,
  uploadAttachments,
  uploadedFiles,
} from "../services/resourceContent.service";
import sendResponse from "../utils/sendResponse";
import { averageOf, collectGrades, gradeBand } from "../services/gradeAverage.service";

type QuestionPayload = {
  question: string;
  options: string[];
  answer: string;
  explanation?: string;
  difficulty?: "easy" | "medium" | "hard";
  type?: "normal" | "scenario" | "image" | "challenge";
  imagePrompt?: string;
  imageUrl?: string;
};

const assertObjectId = (id: unknown, label: string) => {
  if (!id || !Types.ObjectId.isValid(id.toString())) {
    throw new AppError(httpStatus.BAD_REQUEST, `${label} is invalid`);
  }
};

const requireCurrentUserId = (req: any) => {
  const userId = req.user?._id?.toString();
  if (!userId) {
    throw new AppError(httpStatus.UNAUTHORIZED, "User not authenticated");
  }
  return userId;
};

const ensureTeacherOwnsClass = async (teacherId: string, classId: string) => {
  assertObjectId(classId, "classId");

  const classData = await Class.findById(classId);
  if (!classData) {
    throw new AppError(httpStatus.NOT_FOUND, "Class not found");
  }

  if (classData.teacherId.toString() !== teacherId) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You are not allowed to manage grading for this class",
    );
  }

  return classData;
};

const ensureTeacherOwnsSession = async (
  teacherId: string,
  sessionId: string,
) => {
  assertObjectId(sessionId, "sessionId");

  const session = await Quiz.findById(sessionId);
  if (!session) {
    throw new AppError(httpStatus.NOT_FOUND, "Grading session not found");
  }

  if (session.teacherId.toString() !== teacherId) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You are not allowed to manage this grading session",
    );
  }

  return session;
};

const isStudentInClass = async (studentId: string, classData: any) => Boolean(await StuAssignToClass.exists({ studentId, classId: classData._id }));

const ensureStudentCanAccessSession = async (
  studentId: string,
  sessionId: string,
) => {
  assertObjectId(sessionId, "sessionId");

  const session = await Quiz.findById(sessionId);
  if (!session) {
    throw new AppError(httpStatus.NOT_FOUND, "Grading session not found");
  }

  if (session.status !== "published") {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Grading session is not published",
    );
  }

  const classData = await Class.findById(session.classId);
  if (!classData) {
    throw new AppError(httpStatus.NOT_FOUND, "Class not found");
  }

  const isAllowed = await isStudentInClass(studentId, classData);
  if (!isAllowed) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You are not allowed to access this grading session",
    );
  }

  return { session, classData };
};

const getQuestionCount = async (sessionId: string) => {
  const qa = await QuizQA.findOne({ quizId: sessionId }).select("questions");
  return qa?.questions.length || 0;
};

const withSessionMeta = async (session: any, studentId?: string) => {
  const obj = session.toObject ? session.toObject() : session;
  const questionCount = await getQuestionCount(obj._id.toString());
  const result = studentId
    ? await QuizResult.findOne({ quizId: obj._id, studentId }).select(
        "score percentage progress gradeStatus createdAt updatedAt",
      )
    : null;

  return {
    ...obj,
    // Raw files (PDF/Word) also get a short-lived signed downloadUrl.
    attachments: deliverFiles(obj.attachments ?? []),
    questionCount,
    resultStatus: result?.progress?.status ?? "not_started",
    result: result
      ? {
          _id: result._id,
          gradeStatus: result.gradeStatus ?? "pending_review",
          score: result.gradeStatus === "released" ? result.score : undefined,
          percentage: result.gradeStatus === "released" ? result.percentage : undefined,
          progress: result.progress,
          createdAt: result.createdAt,
          updatedAt: result.updatedAt,
        }
      : null,
  };
};

const validateQuestions = (rawQuestions: unknown): QuestionPayload[] => {
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    throw new AppError(httpStatus.BAD_REQUEST, "questions array is required");
  }

  return rawQuestions.map((raw, index) => {
    const item = raw as Partial<QuestionPayload>;
    const question = item.question?.toString().trim();
    const answer = item.answer?.toString().trim();
    const explanation = item.explanation?.toString().trim() || "";
    const imagePrompt = item.imagePrompt?.toString().trim() || "";
    const imageUrl = item.imageUrl?.toString().trim() || "";
    const options = Array.isArray(item.options)
      ? item.options.map((option) => option.toString().trim()).filter(Boolean)
      : [];
    const difficulty =
      item.difficulty === "easy" ||
      item.difficulty === "medium" ||
      item.difficulty === "hard"
        ? item.difficulty
        : "medium";
    const type =
      item.type === "normal" ||
      item.type === "scenario" ||
      item.type === "image" ||
      item.type === "challenge"
        ? item.type
        : imageUrl || imagePrompt
          ? "image"
          : "normal";

    if (!question) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        `questions[${index}].question is required`,
      );
    }
    if (!answer) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        `questions[${index}].answer is required`,
      );
    }
    if (!options.length) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        `questions[${index}].options is required`,
      );
    }
    if (!options.includes(answer)) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        `questions[${index}].answer must match one option`,
      );
    }

    return {
      question,
      options,
      answer,
      explanation,
      difficulty,
      type,
      imagePrompt,
      imageUrl,
    };
  });
};

const getOrCreateResult = async (sessionId: string, studentId: string) => {
  let result = await QuizResult.findOne({ quizId: sessionId, studentId });
  if (result) return result;

  const session = await Quiz.findById(sessionId);
  if (!session) {
    throw new AppError(httpStatus.NOT_FOUND, "Grading session not found");
  }

  const qa = await QuizQA.findOne({ quizId: sessionId });
  if (!qa) {
    throw new AppError(httpStatus.NOT_FOUND, "Questions not found");
  }

  result = await QuizResult.create({
    quizId: sessionId,
    studentId,
    answers: qa.questions.map((q) => ({
      question: q.question,
      selectedAnswer: "",
      isCorrect: null,
    })),
    progress: {
      answeredCount: 0,
      totalQuestions: qa.questions.length,
      remainingTime: session.time,
      status: "ongoing",
    },
  });

  return result;
};

const mergeSubmittedAnswers = (
  result: any,
  submittedAnswers: Array<{ question?: string; selectedAnswer?: string }>,
) => {
  for (const submitted of submittedAnswers) {
    const question = submitted.question?.toString();
    const selectedAnswer = submitted.selectedAnswer?.toString() ?? "";
    const answerIndex = result.answers.findIndex(
      (answer: any) => answer.question === question,
    );

    if (answerIndex !== -1) {
      result.answers[answerIndex].selectedAnswer = selectedAnswer;
    }
  }

  result.progress.answeredCount = result.answers.filter((answer: any) =>
    Boolean(answer.selectedAnswer),
  ).length;
};

const buildProgressRecords = async (studentId: string, classId?: string) => {
  const quizFilter: Record<string, any> = { status: "published" };

  if (classId) {
    assertObjectId(classId, "classId");
    const classData = await Class.findById(classId);
    if (!classData) {
      throw new AppError(httpStatus.NOT_FOUND, "Class not found");
    }
    const isAllowed = await isStudentInClass(studentId, classData);
    if (!isAllowed) {
      throw new AppError(
        httpStatus.FORBIDDEN,
        "Student is not assigned to this class",
      );
    }
    quizFilter.classId = classId;
  }

  // Assignments (homework) and assessments (quizzes) average together.
  const classIds = quizFilter.classId
    ? [quizFilter.classId]
    : await StuAssignToClass.find({ studentId }).distinct("classId");
  const { items } = await collectGrades({ studentIds: [studentId], classIds });
  const classes = await Class.find({ _id: { $in: [...new Set(items.map((item) => item.classId))] } })
    .select("subject grade section teacherId")
    .populate("teacherId", "username Id type role")
    .lean();
  const classById = new Map(classes.map((cls: any) => [String(cls._id), cls]));

  const records = items
    .sort((x, y) => new Date(y.date ?? 0).getTime() - new Date(x.date ?? 0).getTime())
    .map((item) => {
      const cls: any = classById.get(item.classId);
      return {
        _id: item.resultId,
        sessionId: item.itemId,
        kind: item.kind,
        title: item.title,
        date: item.date,
        score: item.score ?? 0,
        totalQuestions: item.totalQuestions ?? 0,
        pointsPossible: item.pointsPossible ?? null,
        percentage: item.percentage,
        band: gradeBand(item.percentage),
        status: "completed",
        class: cls ? { _id: cls._id, subject: cls.subject, grade: cls.grade, section: cls.section } : null,
        teacher: cls?.teacherId ?? null,
      };
    });

  const overallPercentage = averageOf(items) ?? 0;

  return {
    summary: {
      overallPercentage,
      completedCount: records.length,
    },
    records,
  };
};

const getClassRoster = async (classData: any) => {
  const assigned = await StuAssignToClass.find({ classId: classData._id })
    .populate("studentId", "username Id gradeLevel avatar")
    .sort({ created_at: -1 });

  const assignedStudents = assigned
    .map((relation: any) => relation.studentId)
    .filter(Boolean);

  return assignedStudents;
};

// Cover image is a URL from /grading/question-image (Cloudinary) or an
// AI-generated question image; anything else is dropped.
const normalizeCoverImage = (value: unknown): string => {
  const image = typeof value === "string" ? value.trim() : "";
  if (!image || image.length > 2048) return "";
  return /^https?:\/\//i.test(image) || image.startsWith("/quiz-images/")
    ? image
    : "";
};

const createSession = catchAsync(async (req, res) => {
  const teacherId = requireCurrentUserId(req);
  const { classId, title, description, time, image } = req.body;
  const resultsMode = parseResultsMode(req.body.resultsMode);

  if (!title?.toString().trim()) {
    throw new AppError(httpStatus.BAD_REQUEST, "title is required");
  }

  await ensureTeacherOwnsClass(teacherId, classId);

  const session = await Quiz.create({
    teacherId,
    classId,
    title: title.toString().trim(),
    description: description?.toString() ?? "",
    image: normalizeCoverImage(image),
    time: Number(time) || 5,
    status: "draft",
    ...(resultsMode ? { resultsMode } : {}),
  });

  return sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "Grading session created successfully",
    data: await withSessionMeta(session),
  });
});

const listTeacherSessions = catchAsync(async (req, res) => {
  const teacherId = requireCurrentUserId(req);
  const classId = req.query.classId?.toString();

  const filter: Record<string, any> = { teacherId };
  if (classId) {
    await ensureTeacherOwnsClass(teacherId, classId);
    filter.classId = classId;
  }

  const sessions = await Quiz.find(filter)
    .populate("classId", "subject grade")
    .sort({ createdAt: -1 });
  const data = await Promise.all(
    sessions.map((session) => withSessionMeta(session)),
  );

  return sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Grading sessions fetched successfully",
    data,
  });
});

const getTeacherSession = catchAsync(async (req, res) => {
  const teacherId = requireCurrentUserId(req);
  const session = await ensureTeacherOwnsSession(
    teacherId,
    req.params.sessionId,
  );
  await session.populate("classId", "subject grade");

  return sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Grading session fetched successfully",
    data: await withSessionMeta(session),
  });
});

const updateSession = catchAsync(async (req, res) => {
  const teacherId = requireCurrentUserId(req);
  const session = await ensureTeacherOwnsSession(
    teacherId,
    req.params.sessionId,
  );

  const updates: Record<string, any> = {};
  if (req.body.title !== undefined) updates.title = req.body.title.toString();
  if (req.body.description !== undefined) {
    updates.description = req.body.description.toString();
  }
  if (req.body.time !== undefined) updates.time = Number(req.body.time) || 5;
  if (req.body.image !== undefined) {
    updates.image = normalizeCoverImage(req.body.image);
  }
  const resultsMode = parseResultsMode(req.body.resultsMode);
  if (resultsMode) updates.resultsMode = resultsMode;

  const updated = await Quiz.findByIdAndUpdate(session._id, updates, {
    new: true,
  });

  return sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Grading session updated successfully",
    data: await withSessionMeta(updated),
  });
});

const uploadQuestionImage = catchAsync(async (req, res) => {
  requireCurrentUserId(req);

  if (!req.file) {
    throw new AppError(httpStatus.BAD_REQUEST, "image is required");
  }

  const uploadResult = await uploadToCloudinary(req.file.path);
  if (!uploadResult) {
    throw new AppError(httpStatus.INTERNAL_SERVER_ERROR, "Failed to upload image");
  }

  return sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Question image uploaded successfully",
    data: {
      url: uploadResult.secure_url,
      public_id: uploadResult.public_id,
    },
  });
});

// POST /grading/sessions/:sessionId/attachments (multipart `attachments`, max 10 in total).
const addSessionAttachments = catchAsync(async (req, res) => {
  const teacherId = requireCurrentUserId(req);
  const session = await ensureTeacherOwnsSession(teacherId, req.params.sessionId);
  const files = uploadedFiles(req, "attachments");
  if (!files.length) {
    throw new AppError(httpStatus.BAD_REQUEST, "Choose a PDF, photo or Word document to attach");
  }
  // Check the limit before uploading anything.
  mergeAttachments(session.attachments, [], files.map(() => ({ url: "", public_id: "", filename: "", mimeType: "" })));
  const added = await uploadAttachments(files);
  const updated = await Quiz.findByIdAndUpdate(
    session._id,
    { attachments: mergeAttachments(session.attachments, [], added) },
    { new: true },
  );

  return sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Attachments added",
    data: await withSessionMeta(updated),
  });
});

// DELETE /grading/sessions/:sessionId/attachments  body/query: { publicId | url } or { remove: [...] }
const removeSessionAttachments = catchAsync(async (req, res) => {
  const teacherId = requireCurrentUserId(req);
  const session = await ensureTeacherOwnsSession(teacherId, req.params.sessionId);
  const remove = [
    ...parseIdList(req.body?.remove ?? req.query.remove),
    ...parseIdList(req.body?.publicId ?? req.query.publicId),
    ...parseIdList(req.body?.url ?? req.query.url),
  ];
  if (!remove.length) {
    throw new AppError(httpStatus.BAD_REQUEST, "Choose an attachment to remove");
  }
  const updated = await Quiz.findByIdAndUpdate(
    session._id,
    { attachments: mergeAttachments(session.attachments, remove, []) },
    { new: true },
  );

  return sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Attachment removed",
    data: await withSessionMeta(updated),
  });
});

const publishSession = catchAsync(async (req, res) => {
  const teacherId = requireCurrentUserId(req);
  const session = await ensureTeacherOwnsSession(
    teacherId,
    req.params.sessionId,
  );

  const questionCount = await getQuestionCount(session._id.toString());
  if (!questionCount) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Add questions before publishing this grading session",
    );
  }

  const updated = await Quiz.findByIdAndUpdate(
    session._id,
    { status: "published" },
    { new: true },
  );

  return sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Grading session published successfully",
    data: await withSessionMeta(updated),
  });
});

const upsertQuestions = catchAsync(async (req, res) => {
  const teacherId = requireCurrentUserId(req);
  const session = await ensureTeacherOwnsSession(
    teacherId,
    req.params.sessionId,
  );
  const questions = validateQuestions(req.body.questions);
  if (new Set(questions.map(q => q.question)).size !== questions.length) throw new AppError(400, "Question text must be unique");
  if (await QuizResult.exists({ quizId: session._id })) throw new AppError(409, "Questions cannot change after students start an assessment");

  const qa = await QuizQA.findOneAndUpdate(
    { quizId: session._id },
    { quizId: session._id, questions },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  );

  return sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Grading questions saved successfully",
    data: qa,
  });
});

const getQuestions = catchAsync(async (req, res) => {
  const userId = requireCurrentUserId(req);
  const userType = (req.user as any).type;
  const sessionId = req.params.sessionId;

  if (userType === "teacher") {
    await ensureTeacherOwnsSession(userId, sessionId);
  } else if (userType === "student") {
    await ensureStudentCanAccessSession(userId, sessionId);
  } else {
    throw new AppError(httpStatus.FORBIDDEN, "Access denied");
  }

  const qa = await QuizQA.findOne({ quizId: sessionId });
  if (!qa) {
    throw new AppError(httpStatus.NOT_FOUND, "Questions not found");
  }

  const data =
    userType === "student"
      ? {
          _id: qa._id,
          quizId: qa.quizId,
          questions: qa.questions.map((question) => ({
            question: question.question,
            options: question.options,
            difficulty: question.difficulty,
            type: question.type,
            imageUrl: question.imageUrl,
          })),
        }
      : qa;

  return sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Grading questions fetched successfully",
    data,
  });
});

const listStudentSessions = catchAsync(async (req, res) => {
  const studentId = requireCurrentUserId(req);
  const classId = req.query.classId?.toString();

  if (!classId) {
    throw new AppError(httpStatus.BAD_REQUEST, "classId query is required");
  }

  assertObjectId(classId, "classId");
  const classData = await Class.findById(classId);
  if (!classData) {
    throw new AppError(httpStatus.NOT_FOUND, "Class not found");
  }

  const isAllowed = await isStudentInClass(studentId, classData);
  if (!isAllowed) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You are not allowed to access grading sessions for this class",
    );
  }

  const sessions = await Quiz.find({
    classId,
    status: "published",
  }).sort({ created_at: -1 });

  const data = await Promise.all(
    sessions.map((session) => withSessionMeta(session, studentId)),
  );

  return sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Student grading sessions fetched successfully",
    data,
  });
});

const startSession = catchAsync(async (req, res) => { res.json({ success: true, data: await startAssessment(req.user, req.params.sessionId) }); });
const saveProgress = catchAsync(async (req, res) => { res.json({ success: true, data: await saveAssessment(req.user, req.params.sessionId, [{ question: req.body.question, selectedAnswer: req.body.selectedAnswer }]) }); });
const submitSession = catchAsync(async (req, res) => { res.json({ success: true, data: await saveAssessment(req.user, req.params.sessionId, req.body.answers ?? [], true) }); });

const getStudentProgress = catchAsync(async (req, res) => {
  const studentId = requireCurrentUserId(req);
  const classId = req.query.classId?.toString();
  const data = await buildProgressRecords(studentId, classId);

  return sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Grading progress fetched successfully",
    data,
  });
});

const getChildProgress = catchAsync(async (req, res) => {
  const parentId = requireCurrentUserId(req);
  const childId = (
    req.query.childId ||
    req.query.childsid ||
    req.query.childsId ||
    req.query.studentId
  )?.toString();
  const classId = req.query.classId?.toString();

  if (!childId) {
    throw new AppError(httpStatus.BAD_REQUEST, "childId query is required");
  }
  assertObjectId(childId, "childId");

  const relation = await ParentsChild.findOne({ parentId, childId });
  if (!relation) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You are not allowed to view this child's grading progress",
    );
  }

  const data = await buildProgressRecords(childId, classId);

  return sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Child's grading progress fetched successfully",
    data,
  });
});

const getSessionResults = catchAsync(async (req, res) => {
  const teacherId = requireCurrentUserId(req);
  const session = await ensureTeacherOwnsSession(
    teacherId,
    req.params.sessionId,
  );
  const classData = await Class.findById(session.classId);
  if (!classData) {
    throw new AppError(httpStatus.NOT_FOUND, "Class not found");
  }

  const roster = await getClassRoster(classData);
  const results = await QuizResult.find({ quizId: session._id })
    .populate("studentId", "username name Id grade gradeLevel avatar")
    .sort({ updatedAt: -1 });

  const resultByStudent = new Map(
    results.map((result: any) => [result.studentId?._id?.toString(), result]),
  );

  const attended = results.filter(
    (result: any) => result.progress?.status === "completed",
  );
  const averagePercentage = attended.length
    ? Math.round(
        attended.reduce(
          (sum: number, result: any) => sum + (result.percentage || 0),
          0,
        ) / attended.length,
      )
    : 0;

  const notAttendedStudents = roster.filter((student: any) => {
    const result = resultByStudent.get(student._id?.toString());
    return !result || result.progress?.status !== "completed";
  });

  return sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Grading session results fetched successfully",
    data: {
      session: await withSessionMeta(session),
      summary: {
        assignedStudents: roster.length,
        startedStudents: results.length,
        attendedStudents: attended.length,
        notAttendedStudents: notAttendedStudents.length,
        averagePercentage,
      },
      results: results.map((result: any) => ({
        _id: result._id,
        studentId: result.studentId,
        score: result.score ?? 0,
        totalQuestions:
          result.progress?.totalQuestions ?? result.answers.length,
        percentage: result.percentage ?? 0,
        status: result.progress?.status ?? "ongoing",
        gradeStatus: result.gradeStatus ?? "pending_review",
        autoGraded: result.autoGraded === true,
        source: result.source ?? "online",
        submittedAt:
          result.progress?.status === "completed" ? result.updatedAt : null,
        updatedAt: result.updatedAt,
      })),
      notAttendedStudents,
    },
  });
});

export const getSingleStudentGrading = catchAsync(async (req, res) => {
  const { studentId } = req.params;

  // =====================
  // 1. FETCH ALL GRADING
  // =====================
  const quizIds = req.query.classId ? await Quiz.find({ classId: req.query.classId }).distinct("_id") : null;
  const gradingData = await QuizResult.find({
    studentId, ...(quizIds ? { quizId: { $in: quizIds } } : {}),
    ...(["parent", "student"].includes(req.user?.type) ? { gradeStatus: "released" } : {}),
  })
    .populate("quizId", "title description classId")
    .sort({ createdAt: -1 });



  // =====================
  // 2. FORMAT RESPONSE
  // =====================
  const formatted = gradingData.map((item) => ({
    _id: item._id,
    quiz: item.quizId,
    score: item.score,
    percentage: item.percentage,
    progress: item.progress,
    status: item.progress?.status, gradeStatus: item.gradeStatus ?? "pending_review", createdAt: item.createdAt,
    answeredCount: item.progress?.answeredCount,
    totalQuestions: item.progress?.totalQuestions,
  }));

  // =====================
  // FINAL RESPONSE
  // =====================
  res.status(200).json({
    success: true,
    message: "Student grading fetched successfully",
    data: formatted,
  });
});

const gradingController = {
  createSession,
  listTeacherSessions,
  getTeacherSession,
  updateSession,
  uploadQuestionImage,
  addSessionAttachments,
  removeSessionAttachments,
  publishSession,
  upsertQuestions,
  getQuestions,
  listStudentSessions,
  startSession,
  saveProgress,
  submitSession,
  getStudentProgress,
  getChildProgress,
  getSessionResults,
  getSingleStudentGrading,
};

export default gradingController;
