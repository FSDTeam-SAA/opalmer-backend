import { mediaCleanupPlugin } from '../utils/mediaCleanup.plugin';
import mongoose, { Schema } from 'mongoose'
import { IHomework, HomeworkModel } from '../interface/homework.interface'

const homeworkSchema: Schema<IHomework> = new Schema(
  {
    classId: { type: Schema.Types.ObjectId, ref: 'Class', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, required: true },
    status: { type: String, enum: ['draft', 'published'], default: 'published' },
    pointsPossible: { type: Number, default: 100, min: 1, max: 10000 },
    studentIds: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    standards: { type: [String], default: [] },
    description: { type: String },
    dueDate: { type: Date },
      file: {
      type: [
        {
          public_id: { type: String, default: "" },
          filename: { type: String, default: "" },
          url: { type: String, default: "" }
        }
      ],
      default: []
    },
    archived: { type: Boolean, default: false },
    // One collection serves Assignments and Homework; they stay separate in every list.
    kind: { type: String, enum: ['assignment', 'homework'], default: 'assignment', index: true },
    // An assignment can belong to a day's lesson. Archiving that lesson never touches this row.
    lessonId: { type: Schema.Types.ObjectId, ref: 'Lesson', required: false, index: true },
    // The "automatically populated date"; teachers may change it. Set on
    // create (hook below), not as a schema default, so old rows keep showing
    // their created date instead of "today".
    assignedDate: { type: Date },
    links: {
      type: [
        {
          _id: false,
          url: { type: String, required: true, maxlength: 2000, match: /^https?:\/\//i },
          title: { type: String, default: '', maxlength: 200 },
          kind: { type: String, enum: ['youtube', 'link'], default: 'link' },
        },
      ],
      default: [],
      validate: { validator: (value: unknown[]) => !value || value.length <= 20, message: 'Add at most 20 links' },
    },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
)

// Static method: Find by class
homeworkSchema.statics.findByClass = async function (classId: string) {
  return await this.find({ classId })
}

// Static method: Find by user
homeworkSchema.statics.findByUser = async function (userId: string) {
  return await this.find({ userId })
}

homeworkSchema.index({ classId: 1, kind: 1, assignedDate: -1 });
homeworkSchema.pre('validate', function (next) {
  if (this.isNew && !this.assignedDate) this.assignedDate = new Date();
  next();
});

homeworkSchema.plugin(mediaCleanupPlugin, { model: 'Homework' });

export const Homework = mongoose.model<IHomework, HomeworkModel>(
  'Homework',
  homeworkSchema
)
