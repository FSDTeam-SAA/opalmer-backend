import { mediaCleanupPlugin } from '../utils/mediaCleanup.plugin';
import mongoose, { Schema } from "mongoose";
import { ILesson, LessonModel } from "../interface/lesson.interface";

const lessonSchema: Schema<ILesson> = new Schema(
  {
    studentId: { type: Schema.Types.ObjectId, ref: "User", required: false },
    title: { type: String, required: true, default: "Lesson" },
    teacherId: { type: Schema.Types.ObjectId, ref: "User" },
    classId: { type: Schema.Types.ObjectId, ref: "Class" },
    // Daily lesson: date (auto-filled, editable), learning standard, objective and summary.
    // Set on create (hook below) rather than as a schema default, so old
    // lessons keep their created date instead of showing "today".
    lessonDate: { type: Date, index: true },
    standard: { type: String, default: "", maxlength: 2000 },
    objective: { type: String, default: "" },
    summary: { type: String, default: "", maxlength: 20000 },
    // Legacy free-text note; screens show it when summary is empty.
    note: { type: String, default: "" },
    document: {
      public_id: { type: String, default: "" },
      url: { type: String, default: "" },
    },
    isArchived: { type: Boolean, default: false },
  },

  {
    timestamps: { createdAt: "created_at", updatedAt: "updated_at" },
    versionKey: false,
  }
);

lessonSchema.pre("validate", function (next) {
  if (this.isNew && !this.lessonDate) this.lessonDate = new Date();
  next();
});

lessonSchema.plugin(mediaCleanupPlugin, { model: 'Lesson' });

export const Lesson = mongoose.model<ILesson, LessonModel>(
  "Lesson",
  lessonSchema
);
