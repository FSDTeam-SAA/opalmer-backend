import { assertUser, selectedStudentIds } from "../services/access.service";
import httpStatus from "http-status";
import mongoose from "mongoose";
import AppError from "../errors/AppError";
import { Class } from "../models/class.model";
import { Homework } from "../models/homework.model";
import { Lesson } from "../models/lesson.model";
import { generateHomeworkDraft } from "../services/homeworkAI.service";
import { StuAssignToClass } from "../models/stuAssignToClass.model";
import { User } from "../models/user.model";
import { notifyClass, createNotification } from "../sockets/notification.service";
import catchAsync from "../utils/catchAsync";
import { uploadToCloudinary } from "../utils/cloudinary";
import sendResponse from "../utils/sendResponse";

// Teachers paste standards, one per line (semicolons also separate). Commas
// stay inside a standard because standard descriptions often contain them.
export const parseStandards = (value: unknown): string[] => {
  let list: unknown[] = [];
  if (Array.isArray(value)) list = value;
  else if (typeof value === "string") {
    const text = value.trim();
    if (text.startsWith("[")) { try { const parsed = JSON.parse(text); list = Array.isArray(parsed) ? parsed : [text]; } catch { list = [text]; } }
    else list = text.split(/\r?\n|;/);
  }
  const seen = new Set<string>();
  return list
    .map(item => String(item ?? "").trim().slice(0, 300))
    .filter(item => item && !seen.has(item.toLowerCase()) && seen.add(item.toLowerCase()))
    .slice(0, 50);
};


type HomeworkKind = "assignment" | "homework";
type HomeworkLink = { url: string; title: string; kind: "youtube" | "link" };

export const parseKind = (value: unknown, fallback?: HomeworkKind): HomeworkKind | undefined => {
  if (value === undefined || value === null || value === "") return fallback;
  if (value === "assignment" || value === "homework") return value;
  throw new AppError(httpStatus.BAD_REQUEST, "kind must be assignment or homework");
};

const YOUTUBE_HOSTS = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i;
export const isYoutubeUrl = (url: string) => {
  try { return YOUTUBE_HOSTS.test(new URL(url).hostname); } catch { return false; }
};

/**
 * Links arrive as an array (JSON body) or as a JSON string (multipart form).
 * Only http(s) URLs without credentials are kept; YouTube links are tagged so
 * every app can show them with a play icon.
 */
export const parseLinks = (value: unknown): HomeworkLink[] => {
  let list: unknown[] = [];
  if (Array.isArray(value)) list = value;
  else if (typeof value === "string" && value.trim()) {
    const text = value.trim();
    if (text.startsWith("[")) {
      try { const parsed = JSON.parse(text); list = Array.isArray(parsed) ? parsed : []; }
      catch { throw new AppError(httpStatus.BAD_REQUEST, "Links could not be read. Check them and try again."); }
    } else list = text.split(/\r?\n/);
  }
  const seen = new Set<string>();
  const links: HomeworkLink[] = [];
  for (const item of list) {
    const raw = typeof item === "string" ? item : (item as any)?.url;
    const url = String(raw ?? "").trim();
    if (!url) continue;
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new AppError(httpStatus.BAD_REQUEST, `"${url.slice(0, 80)}" is not a valid link. Links must start with http:// or https://`); }
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || url.length > 2000) {
      throw new AppError(httpStatus.BAD_REQUEST, `"${url.slice(0, 80)}" is not allowed. Links must start with http:// or https://`);
    }
    if (seen.has(url)) continue;
    seen.add(url);
    const title = typeof item === "object" && item ? String((item as any).title ?? "").trim().slice(0, 200) : "";
    links.push({ url, title, kind: isYoutubeUrl(url) ? "youtube" : "link" });
  }
  if (links.length > 20) throw new AppError(httpStatus.BAD_REQUEST, "Add at most 20 links");
  return links;
};

const parseOptionalDate = (value: unknown, label: string): Date | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) throw new AppError(httpStatus.BAD_REQUEST, `Invalid ${label}`);
  return date;
};

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A lesson linked to an assignment must belong to the same class. */
const assertLessonInClass = async (lessonId: unknown, classId: unknown) => {
  if (!mongoose.Types.ObjectId.isValid(String(lessonId))) throw new AppError(httpStatus.BAD_REQUEST, "Invalid lesson ID");
  const lesson = await Lesson.findById(lessonId);
  if (!lesson) throw new AppError(httpStatus.BAD_REQUEST, "Lesson not found");
  if (String(lesson.classId) !== String(classId)) throw new AppError(httpStatus.BAD_REQUEST, "The lesson belongs to another class");
};

/**
 * Shared list filters (kind, lessonId, from/to, q, subject). Returned as
 * conditions to AND with each endpoint's own access filter, so access rules
 * stay untouched.
 */
export const homeworkListConditions = async (query: Record<string, any>) => {
  const and: Record<string, any>[] = [];
  const kind = parseKind(typeof query.kind === "string" ? query.kind : undefined);
  if (kind === "homework") and.push({ kind: "homework" });
  if (kind === "assignment") and.push({ $or: [{ kind: "assignment" }, { kind: { $exists: false } }, { kind: null }] });
  if (query.lessonId !== undefined && query.lessonId !== "") {
    if (!mongoose.Types.ObjectId.isValid(String(query.lessonId))) throw new AppError(httpStatus.BAD_REQUEST, "Invalid lesson ID");
    and.push({ lessonId: String(query.lessonId) });
  }
  const from = parseOptionalDate(query.from, "from date");
  const toDay = parseOptionalDate(query.to, "to date");
  if (from || toDay) {
    const range: Record<string, Date> = {};
    if (from) range.$gte = from;
    // A plain YYYY-MM-DD "to" includes that whole day.
    if (toDay) range.$lte = /^\d{4}-\d{2}-\d{2}$/.test(String(query.to)) ? new Date(toDay.getTime() + 86_399_999) : toDay;
    and.push({ $or: [{ assignedDate: range }, { assignedDate: { $exists: false }, created_at: range }, { assignedDate: null, created_at: range }] });
  }
  const q = typeof query.q === "string" ? query.q.trim().slice(0, 200) : "";
  if (q) {
    const rx = new RegExp(escapeRegex(q), "i");
    and.push({ $or: [{ title: rx }, { description: rx }] });
  }
  const subject = typeof query.subject === "string" ? query.subject.trim().slice(0, 100) : "";
  if (subject) {
    const classIds = await Class.find({ subject: new RegExp(escapeRegex(subject), "i") }).distinct("_id");
    and.push({ classId: { $in: classIds } });
  }
  return and;
};

const effectiveDate = (row: any) => new Date(row?.assignedDate ?? row?.created_at ?? 0).getTime();

/** Same shape for old and new rows: kind, assignedDate and links are always present. */
export const presentHomework = (row: any) => {
  const data = typeof row?.toObject === "function" ? row.toObject() : { ...row };
  data.kind = data.kind ?? "assignment";
  data.assignedDate = data.assignedDate ?? data.created_at;
  data.links = Array.isArray(data.links) ? data.links : [];
  if (data.lessonId === undefined) data.lessonId = null;
  if (data.classId && typeof data.classId === "object" && data.classId.subject !== undefined && !data.classId.className) {
    data.classId.className = `Grade ${data.classId.grade ?? ""} ${data.classId.subject}`.replace(/\s+/g, " ").trim();
  }
  return data;
};

export const sortNewestFirst = <T>(rows: T[]) => [...rows].sort((a, b) => effectiveDate(b) - effectiveDate(a));

/*************************
 * CREATE HOMEWORK       *
 *************************/
export const createHomework = catchAsync(async (req, res) => {
  const data = req.body;
  if (!data.classId)
    throw new AppError(httpStatus.BAD_REQUEST, "Class ID is required");
  if (!data.userId)
    throw new AppError(httpStatus.BAD_REQUEST, "User ID is required");
  if (!data.title)
    throw new AppError(httpStatus.BAD_REQUEST, "Title is required");

  // ✅ Check if class exists
  const classExists = await Class.findById(data.classId);
  if (!classExists)
    throw new AppError(httpStatus.BAD_REQUEST, "Class not found");

  // ✅ Check if user exists
  const userExists = await User.findById(data.userId);
  if (!userExists) throw new AppError(httpStatus.BAD_REQUEST, "User not found");

  let files: { public_id: string; url: string; filename?: string }[] = [];

  if (req.files && Array.isArray(req.files)) {
    // Loop through all uploaded files
    for (const file of req.files) {
      const uploadResult = await uploadToCloudinary(file.path);
      if (!uploadResult) throw new AppError(502, "Attachment upload failed");
      if (uploadResult) {
        files.push({
          filename: file.originalname,
          public_id: uploadResult.public_id,
          url: uploadResult.secure_url,
        });
      }
    }
  }

  if ("standards" in data) data.standards = parseStandards(data.standards);
  data.kind = parseKind(data.kind, "assignment");
  data.links = parseLinks(data.links);
  data.assignedDate = parseOptionalDate(data.assignedDate, "assigned date") ?? new Date();
  if (data.lessonId === "" || data.lessonId === "null") delete data.lessonId;
  if (data.lessonId) await assertLessonInClass(data.lessonId, data.classId);
  const homework = await Homework.create({ ...data, file: files });

  if (homework.status !== 'draft') await notifyClass({ classId: homework.classId, type: 'homework', id: homework._id, message: (homework.kind === 'homework' ? 'New homework: ' : 'New assignment: ') + homework.title, eventKey: 'homework:' + homework._id, notifyStudent: data.notifyStudent !== false && data.notifyStudent !== "false", notifyParent: data.notifyParent !== false && data.notifyParent !== "false" });

  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: homework.kind === "homework" ? "Homework created successfully" : "Assignment created successfully",
    data: presentHomework(homework),
  });
});

/*************************
 * GET HOMEWORK BY ID     *
 *************************/
export const getHomeworkById = catchAsync(async (req, res) => {
  const { id } = req.params;

  if (!mongoose.Types.ObjectId.isValid(id))
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid homework ID");

  const homework = await Homework.findById(id).populate("lessonId", "title lessonDate isArchived");
  if (!homework) throw new AppError(httpStatus.NOT_FOUND, "Homework not found");

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Homework fetched successfully",
    data: presentHomework(homework),
  });
});

/*************************
 * GET HOMEWORK BY CLASS  *
 *************************/
export const getHomeworkByClass = catchAsync(async (req, res) => {
  const { classId } = req.params;
  const { archived } = req.query;

  if (!mongoose.Types.ObjectId.isValid(classId))
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid class ID");

  const filter: Record<string, any> = { classId };
  if (archived === "true") filter.archived = true;
  else if (archived === "false") filter.archived = false;

  if (['student', 'parent'].includes(req.user?.type)) filter.status = { $ne: 'draft' };
  if (req.user?.type === 'parent') filter.$or = [{ studentIds: { $size: 0 } }, { studentIds: { $exists: false } }, { studentIds: { $in: await selectedStudentIds(req.user, req.query.childId, classId) } }];
  if (req.user?.type === 'student') filter.$or = [{ studentIds: { $size: 0 } }, { studentIds: { $exists: false } }, { studentIds: req.user._id }];
  const conditions = await homeworkListConditions(req.query as Record<string, any>);
  if (conditions.length) filter.$and = conditions;
  const rows = await Homework.find(filter).populate("lessonId", "title lessonDate isArchived").sort({ created_at: -1 });
  const homework = sortNewestFirst(rows.map(presentHomework));

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Homework for class fetched successfully",
    data: homework,
  });
});

/*************************
 * GET HOMEWORK BY USER   *
 *************************/
export const getHomeworkByUser = catchAsync(async (req, res) => {
  const { userId } = req.params;

  if (!mongoose.Types.ObjectId.isValid(userId))
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid user ID");

  const target = await assertUser(req.user, userId);
  const classIds = target.type === "student" ? await StuAssignToClass.find({ studentId: userId }).distinct("classId") : [];
  const filter: Record<string, any> = target.type === "student" ? {
    classId: req.query.classId ? { $in: classIds.filter(c => String(c) === String(req.query.classId)) } : { $in: classIds },
    status: { $ne: "draft" }, $or: [{ studentIds: { $size: 0 } }, { studentIds: { $exists: false } }, { studentIds: userId }],
  } : { userId, ...(req.query.classId && mongoose.Types.ObjectId.isValid(String(req.query.classId)) ? { classId: String(req.query.classId) } : {}) };
  if (req.query.archived === "true") filter.archived = true;
  else if (req.query.archived === "false") filter.archived = false;
  const conditions = await homeworkListConditions(req.query as Record<string, any>);
  if (conditions.length) filter.$and = conditions;
  const rows = await Homework.find(filter)
    .populate("lessonId", "title lessonDate isArchived")
    .populate("classId", "subject grade section")
    .sort({ created_at: -1 });
  const homework = sortNewestFirst(rows.map(presentHomework));

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Homework for user fetched successfully",
    data: homework,
  });
});

/*************************
 * UPDATE HOMEWORK        *
 *************************/
export const updateHomework = catchAsync(async (req, res) => {
  const { id } = req.params;

  if (!mongoose.Types.ObjectId.isValid(id))
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid homework ID");
  const current = await Homework.findById(id);
  if (!current) throw new AppError(httpStatus.NOT_FOUND, "Homework not found");
  const fields = ["title", "description", "dueDate", "status", "pointsPossible", "standards", "archived", "kind", "lessonId", "assignedDate", "links"];
  const updates: Record<string, any> = Object.fromEntries(fields.filter(key => key in req.body).map(key => [key, req.body[key]]));
  const unset: Record<string, 1> = {};
  if ("standards" in updates) updates.standards = parseStandards(updates.standards);
  if ("kind" in updates) updates.kind = parseKind(updates.kind, current.kind ?? "assignment");
  if ("links" in updates) updates.links = parseLinks(updates.links);
  if ("assignedDate" in updates) updates.assignedDate = parseOptionalDate(updates.assignedDate, "assigned date") ?? current.assignedDate ?? new Date();
  if ("lessonId" in updates) {
    if (updates.lessonId === "" || updates.lessonId === null || updates.lessonId === "null") { delete updates.lessonId; unset.lessonId = 1; }
    else await assertLessonInClass(updates.lessonId, current.classId);
  }
  if (updates.dueDate === "" || updates.dueDate === "null") { delete updates.dueDate; unset.dueDate = 1; }

  // Attachments: `keepFiles` (JSON list of URLs or public IDs) keeps those
  // existing files and adds the new uploads. Without it, new uploads replace
  // the old ones (older app versions).
  let kept: any[] | null = null;
  if ("keepFiles" in req.body) {
    let keep: unknown = req.body.keepFiles;
    if (typeof keep === "string") { try { keep = JSON.parse(keep); } catch { keep = []; } }
    const wanted = new Set((Array.isArray(keep) ? keep : []).map(item => String(item)));
    kept = (current.file ?? []).filter((f: any) => wanted.has(String(f.url)) || wanted.has(String(f.public_id)));
    updates.file = kept;
  }

  if (req.files && Array.isArray(req.files) && req.files.length) {
    let files: { public_id: string; url: string; filename?: string }[] = [];

    for (const file of req.files) {
      const uploadResult = await uploadToCloudinary(file.path);
      if (!uploadResult) throw new AppError(502, "Attachment upload failed");
      if (uploadResult) {
        files.push({
          filename: file.originalname,
          public_id: uploadResult.public_id,
          url: uploadResult.secure_url,
        });
      }
    }
    updates.file = [...(kept ?? []), ...files];
  }

  const updatedHomework = await Homework.findByIdAndUpdate(id, Object.keys(unset).length ? { $set: updates, $unset: unset } : updates, {
    new: true, runValidators: true,
  }).populate("lessonId", "title lessonDate isArchived");
  if (!updatedHomework)
    throw new AppError(httpStatus.NOT_FOUND, "Homework not found");

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Homework updated successfully",
    data: presentHomework(updatedHomework),
  });
});

/*************************
 * DELETE HOMEWORK        *
 *************************/
export const deleteHomework = catchAsync(async (req, res) => {
  const { id } = req.params;

  if (!mongoose.Types.ObjectId.isValid(id))
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid homework ID");

  const deletedHomework = await Homework.findByIdAndDelete(id);
  if (!deletedHomework)
    throw new AppError(httpStatus.NOT_FOUND, "Homework not found");

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Homework deleted successfully",
  });
});

/*************************
 * ARCHIVE HOMEWORK       *
 *************************/
export const archiveHomework = catchAsync(async (req, res) => {
  const { id } = req.params;
  const { archived } = req.body; // read from request body

  if (!mongoose.Types.ObjectId.isValid(id))
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid homework ID");

  if (typeof archived !== "boolean")
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "archived must be true or false",
    );

  const updatedHomework = await Homework.findByIdAndUpdate(
    id,
    { archived },
    { new: true },
  );

  if (!updatedHomework)
    throw new AppError(httpStatus.NOT_FOUND, "Homework not found");

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: `Homework ${archived ? "archived" : "unarchived"} successfully`,
    data: updatedHomework,
  });
});

/*****************************************************
 * DUPLICATE HOMEWORK (same standards, new due date)  *
 *****************************************************/
// Client: teachers copy standards and add assignments daily for a subject.
export const duplicateHomework = catchAsync(async (req, res) => {
  const source = await Homework.findById(req.params.id).lean();
  if (!source) throw new AppError(httpStatus.NOT_FOUND, "Homework not found");
  const dueDate = req.body.dueDate ? new Date(req.body.dueDate) : undefined;
  if (dueDate && Number.isNaN(dueDate.getTime())) throw new AppError(httpStatus.BAD_REQUEST, "Invalid due date");
  const status = req.body.status === "draft" ? "draft" : "published";
  if (req.body.lessonId) await assertLessonInClass(req.body.lessonId, source.classId);
  // Attachments stay with the original: media cleanup removes files with their owner.
  const homework = await Homework.create({
    classId: source.classId,
    userId: req.body.userId ?? source.userId,
    title: String(req.body.title ?? source.title).trim() || source.title,
    description: req.body.description ?? source.description,
    standards: "standards" in req.body ? parseStandards(req.body.standards) : source.standards ?? [],
    pointsPossible: source.pointsPossible ?? 100,
    studentIds: source.studentIds ?? [],
    status,
    kind: parseKind(req.body.kind, (source as any).kind ?? "assignment"),
    links: "links" in req.body ? parseLinks(req.body.links) : (source as any).links ?? [],
    assignedDate: parseOptionalDate(req.body.assignedDate, "assigned date") ?? new Date(),
    ...(req.body.lessonId ? { lessonId: req.body.lessonId } : {}),
    ...(dueDate ? { dueDate } : {}),
  });
  if (status !== "draft") await notifyClass({ classId: homework.classId, type: "homework", id: homework._id, message: (homework.kind === "homework" ? "New homework: " : "New assignment: ") + homework.title, eventKey: "homework:" + homework._id });
  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "Homework duplicated successfully",
    data: presentHomework(homework),
  });
});


/****************************************************
 * AI DRAFT (teacher types a prompt, edits result)  *
 ****************************************************/
export const homeworkAiDraft = catchAsync(async (req, res) => {
  const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
  if (!prompt) throw new AppError(httpStatus.BAD_REQUEST, "Type what the homework should cover");
  if (prompt.length > 2000) throw new AppError(httpStatus.BAD_REQUEST, "Keep the prompt under 2000 characters");
  const kind = parseKind(req.body?.kind, "homework")!;
  if (!mongoose.Types.ObjectId.isValid(String(req.body?.classId))) throw new AppError(httpStatus.BAD_REQUEST, "Class ID is required");
  const cls: any = await Class.findById(req.body.classId);
  if (!cls) throw new AppError(httpStatus.BAD_REQUEST, "Class not found");
  let lessonTitle: string | undefined;
  if (req.body?.lessonId && mongoose.Types.ObjectId.isValid(String(req.body.lessonId))) {
    const lesson: any = await Lesson.findById(req.body.lessonId);
    if (lesson && String(lesson.classId) === String(cls._id)) lessonTitle = lesson.title;
  }
  const draft = await generateHomeworkDraft({ prompt, kind, subject: cls.subject, grade: cls.grade, lessonTitle });
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: "Draft ready. Review and edit before saving.", data: draft });
});
