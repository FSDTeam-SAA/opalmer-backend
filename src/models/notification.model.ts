import mongoose, { Schema, Model } from 'mongoose'
import { INotification } from '../interface/notification.interface'

// Normalized deep-link category per stored notification type. `type` keeps its
// fine-grained value (apps already route on it); `id` is the referenced record.
const CATEGORY: Record<string, string> = {
  grade: 'grade', quiz_result: 'grade', assignment_grade: 'grade',
  homework: 'homework', submission: 'homework',
  message: 'message',
  announcement: 'announcement', admin_announcement: 'announcement',
  attendance: 'attendance',
  behavior: 'behavior',
  quiz: 'quiz',
  resource: 'resource', homework_help: 'resource',
}
export const notificationCategory = (type: unknown) => CATEGORY[String(type ?? '').toLowerCase()] ?? 'other'
export const notificationLink = (doc: { type?: unknown; id?: unknown }) => ({
  referenceId: doc.id ?? null,
  category: notificationCategory(doc.type),
  ...(doc.type === 'homework_help' || doc.type === 'homework' || doc.type === 'submission' || doc.type === 'assignment_grade' ? { homeworkId: doc.id ?? null } : {}),
})

const notificationSchema: Schema<INotification> = new Schema(
  {
    to: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    message: {
      type: String,
      required: true,
    },
    studentId: { type: Schema.Types.ObjectId, ref: 'User' },
    classId: { type: Schema.Types.ObjectId, ref: 'Class' },
    eventKey: { type: String },
    deliveryStatus: { type: String, enum: ['pending', 'delivered', 'failed', 'in_app'], default: 'pending' },
    deliveryError: String,
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: Date.now },
    claimedAt: Date,
    deliveredAt: Date,
    isViewed: {
      type: Boolean,
      default: false,
    },
    type: {
      type: String,
      required: true,
    },
    id: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
  },
  {
    timestamps: true,
    // Deep-link fields for the apps (see notificationLink).
    toJSON: { transform: (_doc, ret: any) => Object.assign(ret, notificationLink(ret)) },
    toObject: { transform: (_doc, ret: any) => Object.assign(ret, notificationLink(ret)) },
  }
)

notificationSchema.index({ eventKey: 1 }, { unique: true, sparse: true });

export const Notification: Model<INotification> = mongoose.model<INotification>(
  'Notification',
  notificationSchema
)
