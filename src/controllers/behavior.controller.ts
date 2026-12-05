import { visibleStudentIds } from "../services/access.service";
import { StuAssignToClass } from "../models/stuAssignToClass.model";
import mongoose from "mongoose";
import AppError from "../errors/AppError";
import { Behavior } from "../models/behavior.model";
import { ParentsChild } from "../models/parentsChild.model";
import { User } from "../models/user.model";
import catchAsync from "../utils/catchAsync";
import sendResponse from "../utils/sendResponse";
import { BEHAVIOR_CODES, findBehaviorCode } from "../constants/behaviorCodes";
import { emitStudentDataChanged, emitUserDataChanged, notifyStudentFamily } from "../sockets/notification.service";

// Applies the numbered behavior code: validates it, stores its label and fills
// state, severity and message from the code when the teacher left them out.
export const applyBehaviorCode = (body: Record<string, any>, partial = false) => {
  const hasCode = body.code !== undefined && body.code !== null && body.code !== "";
  if (!hasCode) {
    if (body.code === null || body.code === "") { body.code = undefined; body.codeLabel = undefined; }
    if (!partial && !String(body.message ?? "").trim()) throw new AppError(400, "Choose a behavior code or write a note");
    return body;
  }
  const entry = findBehaviorCode(body.code);
  if (!entry) throw new AppError(400, "Unknown behavior code");
  body.code = entry.code;
  body.codeLabel = entry.label;
  body.state = body.state || entry.state;
  body.severity = body.severity || entry.severity;
  body.message = String(body.message ?? "").trim() || entry.label;
  return body;
};

// Parents and the student see coded behavior immediately (client: everything
// must be real time). Private records only refresh the teacher's own devices.
const announceBehavior = async (behavior: any, action: "created" | "updated" | "deleted") => {
  const base = { type: "behavior", id: behavior._id, studentId: behavior.studentId, classId: behavior.classId };
  emitUserDataChanged(behavior.teacherId, base);
  if (behavior.parentVisible === false) return;
  if (action === "created") {
    const label = behavior.code ? `${behavior.code} – ${behavior.codeLabel}` : behavior.message;
    await notifyStudentFamily({ ...base, message: `New behavior record: ${label}`, eventKey: `behavior:${behavior._id}` });
  } else {
    await emitStudentDataChanged(base);
  }
};

const getBehaviorCodes = catchAsync(async (_req, res) => {
  return sendResponse(res, {
    statusCode: 200,
    success: true,
    message: "Behavior codes fetched successfully",
    data: BEHAVIOR_CODES,
  });
});

const createBehavior = catchAsync(async (req, res) => {
  const { _id: userId } = req.user as any;
  const { studentId } = req.body;

  const teacher = await User.findById(userId);
  if (!teacher) {
    throw new AppError(400, "Teacher not found");
  }

  const student = await User.findById(studentId);
  if (!student) {
    throw new AppError(400, "Student not found");
  }

  const result = await Behavior.create({
    ...applyBehaviorCode({ ...req.body }),
    studentId,
    teacherId: userId,
  });
  await announceBehavior(result, "created");

  return sendResponse(res, {
    statusCode: 200,
    success: true,
    message: "Behavior created successfully",
    data: result,
  });
});

const getSingleBehavior = catchAsync(async (req, res) => {
  try {
    const { behaviorId } = req.params;

    const behavior = await Behavior.findById(behaviorId);
    if (!behavior) {
      throw new AppError(400, "Behavior not found");
    }

    const result = await Behavior.findById(behaviorId)
      .populate({
        path: "studentId",
        select: "username email role type",
      })
      .populate({
        path: "teacherId",
        select: "username email role type",
      });

    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Behavior fetched successfully",
      data: result,
    });
  } catch (error) {
    throw new AppError(500, error as string);
  }
});

const getAllBehaviors = catchAsync(async (req, res) => {
  try {
    const students = await visibleStudentIds(req.user);
    const result = await Behavior.find({ studentId: { $in: students }, ...(req.user?.type === "parent" ? { parentVisible: { $ne: false } } : {}) })
      .populate({
        path: "studentId",
        select: "username email role type",
      })
      .populate({
        path: "teacherId",
        select: "username email role type",
      });

    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Behaviors fetched successfully",
      data: result,
    });
  } catch (error) {
    throw new AppError(500, error as string);
  }
});

const getBehaviorByTeacher = catchAsync(async (req, res) => {
  try {
    const { _id: teacherId } = req.user as any;

    const teacher = await User.findById(teacherId);
    if (!teacher) {
      throw new AppError(400, "Teacher not found");
    }

    const result = await Behavior.find({ teacherId })
      .populate({
        path: "studentId",
        select: "username email role type",
      })
      .populate({
        path: "teacherId",
        select: "username email role type",
      });

    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Behaviors fetched successfully",
      data: result,
    });
  } catch (error) {
    throw new AppError(500, error as string);
  }
});

const getBehaviorByStudent = catchAsync(async (req, res) => {
  const authUser = req.user as any;
  const authUserId = authUser?._id;

  if (!authUserId) {
    throw new AppError(401, "User not authenticated");
  }

  let studentId = authUserId;

  if (authUser.type === "parent") {
    const childId = (req.query.childId || req.query.studentId)?.toString();

    if (!childId) {
      throw new AppError(400, "childId query parameter is required");
    }

    const child = await User.findById(childId);
    if (!child || child.type !== "student") {
      throw new AppError(404, "Child student not found");
    }

    const relation = await ParentsChild.findOne({
      parentId: authUserId,
      childId,
    });

    if (!relation) {
      throw new AppError(
        403,
        "You are not allowed to view this child's behavior"
      );
    }

    studentId = childId;
  } else {
    const student = await User.findById(studentId);
    if (!student || student.type !== "student") {
      throw new AppError(400, "Student not found");
    }
  }

  const result = await Behavior.find({ studentId, ...(req.query.classId ? { classId: req.query.classId } : {}), ...(req.user?.type === "parent" ? { parentVisible: { $ne: false } } : {}) })
    .populate({
      path: "studentId",
      select: "username email role type",
    })
    .populate({
      path: "teacherId",
      select: "username email role type",
    });

  return sendResponse(res, {
    statusCode: 200,
    success: true,
    message: "Behaviors fetched successfully",
    data: result,
  });
});

const updateBehavior = catchAsync(async (req, res) => {
  const { behaviorId } = req.params;

  const behavior = await Behavior.findById(behaviorId);
  if (!behavior) {
    throw new AppError(400, "Behavior not found");
  }

  const studentId = req.body.studentId ?? behavior.studentId;
  const student = await User.findById(studentId);
  if (!student) {
    throw new AppError(400, "Student not found");
  }

  const update = applyBehaviorCode({ ...req.body }, true);
  const unset = update.code === undefined && "code" in req.body ? { $unset: { code: 1, codeLabel: 1 } } : {};
  if (update.code === undefined) { delete update.code; delete update.codeLabel; }
  const result = await Behavior.findByIdAndUpdate(behaviorId, { $set: update, ...unset }, {
    new: true,
  });
  if (result) await announceBehavior(result, "updated");
  return sendResponse(res, {
    statusCode: 200,
    success: true,
    message: "Behavior updated successfully",
    data: result,
  });
});

const deleteBehavior = catchAsync(async (req, res) => {
  const { behaviorId } = req.params;

  const result = await Behavior.findByIdAndDelete(behaviorId);
  if (!result) {
    throw new AppError(400, "Behavior not found");
  }
  await announceBehavior(result, "deleted");
  return sendResponse(res, {
    statusCode: 200,
    success: true,
    message: "Behavior deleted successfully",
    data: null,
  });
});

const getBehaviorForMyChild = catchAsync(async (req, res) => {
  try {
    const { studentId } = req.params;
    const { _id: parentId } = req.user as any;

    // parent check
    const parent = await User.findById(parentId);
    if (!parent) {
      throw new AppError(400, "Parent not found");
    }

    // student check + parent validation
    const student = await ParentsChild.findOne({
      parentId,
      childId: studentId,
    });
    if (!student) {
      throw new AppError(400, "It's not your child");
    }

    // behavior fetch
    const result = await Behavior.find({ studentId, ...(req.query.classId ? { classId: req.query.classId } : {}), ...(req.user?.type === "parent" ? { parentVisible: { $ne: false } } : {}) });

    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Behaviors fetched successfully",
      data: result,
    });
  } catch (error) {
    throw new AppError(500, error as string);
  }
});

const getBehaviorsByStudentId = catchAsync(async (req, res) => {
  try {
    const { studentId } = req.params;

    // =========================
    // 1. Get all behaviors
    // =========================
    const behaviors = await Behavior.find({ studentId, ...(req.query.classId ? { classId: req.query.classId } : {}), ...(req.user?.type === "parent" ? { parentVisible: { $ne: false } } : {}) })
      .populate({
        path: "studentId",
        select: "username email role type",
      })
      .populate({
        path: "teacherId",
        select: "username email role type",
      });

    // =========================
    // 2. Add per-behavior percentage
    // =========================
    const behaviorsWithProgress = behaviors.map((item) => {
      return {
        ...item.toObject(),
        progressPercentage: item.state === "positive" ? 100 : 0,
      };
    });

    // =========================
    // 3. Overall progress (optional summary)
    // =========================
    const total = behaviors.length;

    const positiveCount = behaviors.filter(
      (b) => b.state === "positive",
    ).length;

    const overallProgress =
      total === 0 ? 0 : Math.round((positiveCount / total) * 100);

    const progress = {
      total,
      positiveCount,
      progressPercentage: overallProgress,
    };

    // =========================
    // 4. Response
    // =========================
    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Behaviors fetched successfully",
      data: behaviorsWithProgress,
      progress,
    });
  } catch (error: any) {
    throw new AppError(500, error.message || "Something went wrong");
  }
});

const behaviorController = {
  getBehaviorCodes,
  createBehavior,
  getSingleBehavior,
  getAllBehaviors,
  getBehaviorByTeacher,
  getBehaviorByStudent,
  updateBehavior,
  deleteBehavior,
  getBehaviorForMyChild,
  getBehaviorsByStudentId,
};

export default behaviorController;
