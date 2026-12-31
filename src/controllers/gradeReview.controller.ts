import AppError from '../errors/AppError';
import catchAsync from '../utils/catchAsync';
import { Quiz } from '../models/quiz.model';
import { QuizResult } from '../models/quizResult.model';
import { Audit } from '../models/audit.model';
import fs from 'node:fs';
import path from 'node:path';
import { assertClass, objectId } from '../services/access.service';
import { notifyStudentFamily } from '../sockets/notification.service';
import { QuizQA } from '../models/quizQA.model';
import { StuAssignToClass } from '../models/stuAssignToClass.model';
import { deleteFromCloudinary, uploadToCloudinary } from '../utils/cloudinary';
import { scoreAnswers } from '../services/scoring.service';
import { readAnswerSheet, resolveOption } from '../services/scanGrading.service';

const resultForTeacher = async (actor: any, id: string) => {
  const result = await QuizResult.findById(id).populate('studentId', 'username Id avatar gradeLevel');
  if (!result) throw new AppError(404, 'Result not found');
  const quiz = await Quiz.findById(result.quizId);
  if (!quiz) throw new AppError(404, 'Assessment not found');
  await assertClass(actor, quiz.classId, true);
  if (result.progress.status !== 'completed') throw new AppError(409, 'Student has not submitted yet');
  return { result, quiz };
};
export const gradeDetail = catchAsync(async (req, res) => {
  const { result, quiz } = await resultForTeacher(req.user, req.params.resultId);
  res.json({ success: true, data: { result, quiz } });
});
export const reviewGrade = catchAsync(async (req, res) => {
  const { result, quiz } = await resultForTeacher(req.user, req.params.resultId);
  const score = Number(req.body.score ?? result.score);
  const total = result.progress.totalQuestions ?? result.answers.length;
  if (!Number.isFinite(score) || score < 0 || score > total) throw new AppError(400, 'Score is outside the available points');
  const reason = String(req.body.reason ?? '').trim();
  if (score !== result.score && reason.length < 3) throw new AppError(400, 'Explain the reason for overriding the grade');
  const entry = { actorId: req.user!._id, date: new Date(), previousScore: result.score, score, reason };
  // Editing a grade the family can already see (e.g. an auto-released
  // "immediate" result) keeps it published instead of hiding it again.
  const wasReleased = result.gradeStatus === 'released';
  const updated = await QuizResult.findOneAndUpdate({ _id: result._id, updatedAt: result.updatedAt }, { $set: {
    score, percentage: Math.round(score / total * 10000) / 100,
    gradeStatus: wasReleased ? 'released' : 'reviewed', feedback: String(req.body.feedback ?? '').slice(0, 5000), reviewedBy: req.user!._id,
  }, $push: { history: entry } }, { new: true });
  if (!updated) throw new AppError(409, 'Grade changed. Reload and review again.');
  if (wasReleased && score !== result.score) {
    await notifyStudentFamily({ studentId: result.studentId._id, classId: quiz.classId, type: 'grade', id: result._id, message: `Your grade for ${quiz.title} was updated.`, eventKey: `grade:${result._id}:${updated.updatedAt?.toISOString()}` });
  }
  await Audit.create({ actorId: req.user!._id, schoolId: req.user!.schoolId, action: 'grade.review', resource: String(result._id), studentId: result.studentId._id, detail: { ...entry, quizId: quiz._id } });
  res.json({ success: true, data: updated });
});
export const releaseGrade = catchAsync(async (req, res) => {
  const { result, quiz } = await resultForTeacher(req.user, req.params.resultId);
  if (result.gradeStatus !== 'reviewed' && result.gradeStatus !== 'released') throw new AppError(409, 'Review the grade before publishing it');
  const updated = result.gradeStatus === 'released' ? result : await QuizResult.findOneAndUpdate({ _id: result._id, gradeStatus: 'reviewed', updatedAt: result.updatedAt }, { gradeStatus: 'released', releasedAt: new Date() }, { new: true });
  if (!updated) throw new AppError(409, 'Grade changed. Reload and retry.');
  await notifyStudentFamily({ studentId: result.studentId._id, classId: quiz.classId, type: 'grade', id: result._id, message: `A grade for ${quiz.title} has been published.`, notifyStudent: req.body.notifyStudent !== false, notifyParent: req.body.notifyParent !== false, eventKey: `grade:${result._id}:${updated.updatedAt?.toISOString()}` });
  await Audit.create({ actorId: req.user!._id, schoolId: req.user!.schoolId, action: 'grade.release', resource: String(result._id), studentId: result.studentId._id });
  res.json({ success: true, data: updated });
});

export const SCAN_CONFLICT_MESSAGE = 'This student already has a submitted result for this assessment';
export const SCAN_UNREADABLE_MESSAGE = 'The answer sheet could not be read. Retake the photo in good light with the whole page flat and in view.';

/** POST /grading/scan — grade a photographed paper answer sheet with OpenAI vision. */
export const scanGrade = catchAsync(async (req, res) => {
  const file = req.file;
  try {
    if (!file) throw new AppError(400, 'Attach a photo of the answer sheet');
    const quizId = objectId(req.body?.quizId, 'assessment ID');
    const studentId = objectId(req.body?.studentId, 'student ID');
    const replace = req.body.replace === true || req.body.replace === 'true';
    const quiz = await Quiz.findById(quizId);
    if (!quiz) throw new AppError(404, 'Assessment not found');
    await assertClass(req.user, quiz.classId, true);
    if (!await StuAssignToClass.exists({ studentId, classId: quiz.classId })) throw new AppError(403, 'Student is not enrolled in this class');
    const qa = await QuizQA.findOne({ quizId });
    if (!qa?.questions?.length) throw new AppError(400, 'Add questions to this assessment before scanning answer sheets');
    const existing: any = await QuizResult.findOne({ quizId, studentId });
    const hadSubmission = existing?.progress?.status === 'completed';
    if (hadSubmission && !replace) throw new AppError(409, SCAN_CONFLICT_MESSAGE);
    // Never silently overwrite an online attempt the student is still taking.
    if (existing && !hadSubmission && !replace) {
      throw new AppError(409, 'This student has an online attempt in progress for this assessment. Replace it with the scanned sheet?');
    }

    // JPEG/PNG go to OpenAI inline; HEIC is sent as Cloudinary's JPEG rendition.
    const ext = path.extname(file.originalname).toLowerCase();
    const inline = /^\.(jpe?g|png)$/.test(ext)
      ? `data:${ext === '.png' ? 'image/png' : 'image/jpeg'};base64,${(await fs.promises.readFile(file.path)).toString('base64')}`
      : null;
    const uploaded = await uploadToCloudinary(file.path);
    if (!uploaded) throw new AppError(502, 'Answer sheet upload failed. Please retry.');
    const scanImage: string = uploaded.secure_url;
    const discardImage = () => deleteFromCloudinary(uploaded.public_id).catch(() => undefined);

    const questions = qa.questions.map((q: any, i: number) => ({ index: i + 1, question: q.question, options: q.options }));
    let reading;
    try {
      reading = await readAnswerSheet({ imageUrl: inline ?? scanImage.replace(/\.(heic|heif)$/i, '.jpg'), questions });
    } catch (error: any) {
      await discardImage();
      if (error instanceof AppError) throw error;
      console.error('Scan grading failed:', error?.message ?? error);
      if ([401, 403, 404].includes(error?.status)) throw new AppError(503, 'Scan grading is not configured correctly on the server.');
      if (error?.status === 429) throw new AppError(429, 'The AI service is busy or out of credits. Try again shortly.');
      throw new AppError(502, 'Could not read the answer sheet right now. Please try again.');
    }
    const picked = new Map(reading.answers.map(a => [a.index, a.answer]));
    const answers = questions.map(q => ({ question: q.question, selectedAnswer: resolveOption(picked.get(q.index) ?? '', q.options) }));
    if (!reading.readable || !answers.some(a => a.selectedAnswer)) {
      await discardImage();
      throw new AppError(422, SCAN_UNREADABLE_MESSAGE);
    }
    const graded = scoreAnswers(qa.questions, answers);
    const now = new Date();
    const entry = { actorId: req.user!._id, date: now, action: 'scan', previousScore: hadSubmission ? existing.score : undefined, score: graded.score, scanImage };
    let result;
    try {
      result = await QuizResult.findOneAndUpdate(
        // Without replace=true a submission that lands meanwhile is never overwritten.
        { quizId, studentId, ...(replace ? {} : { 'progress.status': { $ne: 'completed' } }) },
        {
          $set: {
            answers: graded.answers, score: graded.score, percentage: graded.percentage,
            progress: { answeredCount: graded.answers.filter(a => a.selectedAnswer).length, totalQuestions: graded.totalQuestions, remainingTime: 0, status: 'completed' },
            submittedAt: now, gradeStatus: 'pending_review', source: 'scan', scanImage, autoGraded: false, feedback: '',
            questionSnapshot: qa.questions.map((q: any) => ({ question: q.question, options: q.options, answer: q.answer })),
          },
          $unset: { releasedAt: 1, reviewedBy: 1 },
          $setOnInsert: { startedAt: now },
          $push: { history: entry },
        },
        { new: true, upsert: true, setDefaultsOnInsert: true },
      ).populate('studentId', 'username Id avatar gradeLevel');
    } catch (error: any) {
      if (error?.code === 11000) throw new AppError(409, SCAN_CONFLICT_MESSAGE);
      throw error;
    }
    await Audit.create({ actorId: req.user!._id, schoolId: req.user!.schoolId, action: 'grade.scan', resource: String(result!._id), studentId, detail: { ...entry, quizId: quiz._id, replaced: hadSubmission } });
    res.json({ success: true, data: { result } });
  } finally {
    // uploadToCloudinary removes the temp file; this covers every early exit.
    if (file?.path) await fs.promises.rm(file.path, { force: true }).catch(() => undefined);
  }
});
