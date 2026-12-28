import { mediaCleanupPlugin } from '../utils/mediaCleanup.plugin';
import { Schema, model } from 'mongoose';
const schema = new Schema({
  homeworkId: { type: Schema.Types.ObjectId, ref: 'Homework', required: true, index: true },
  classId: { type: Schema.Types.ObjectId, ref: 'Class', required: true },
  studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  response: { type: String, default: '', maxlength: 50000 },
  files: [{ url: String, public_id: String, filename: String }],
  status: { type: String, enum: ['draft', 'submitted', 'reviewed', 'released'], default: 'draft' },
  // 'teacher' = graded straight from the gradebook (paper or in-class work, no online hand-in).
  source: { type: String, enum: ['student', 'teacher'], default: 'student' },
  submittedAt: Date, reviewedAt: Date, releasedAt: Date,
  // Handed in after the due date. Late work (for example from an absent
  // student) is always accepted; this only flags it for the teacher.
  late: { type: Boolean, default: false },
  score: { type: Number, min: 0 }, feedback: String,
  history: { type: [Schema.Types.Mixed], default: [] },
}, { timestamps: true });
schema.index({ homeworkId: 1, studentId: 1 }, { unique: true });
schema.plugin(mediaCleanupPlugin, { model: 'Submission' });

export const Submission = model('Submission', schema);
