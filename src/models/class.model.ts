import mongoose, { Schema } from 'mongoose'
import { IClass, ClassModel } from '../interface/class.interface'

const classSchema: Schema<IClass> = new Schema(
  {
    teacherId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    grade: { type: Number, required: true },
    subject: { type: String, required: true },
    section: { type: String },
    schedule: { type: String },
    // School period (1st, 2nd, ...) so a teacher with several classes a day
    // can tell them apart and see them in day order.
    period: { type: Number, min: 1, max: 12 },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
)

export const Class = mongoose.model<IClass, ClassModel>('Class', classSchema)
