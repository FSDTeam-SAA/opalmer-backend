import { InferSchemaType, Schema, model } from 'mongoose';
import { LIBRARY_FRAMEWORKS, LIBRARY_GRADES, LIBRARY_SUBJECTS } from '../constants/library';

// The verified standards list the admin imports. Nothing here is generated.
const schema = new Schema({
  framework: { type: String, enum: LIBRARY_FRAMEWORKS, required: true },
  code: { type: String, required: true, maxlength: 120 },
  grades: { type: [{ type: String, enum: LIBRARY_GRADES }], required: true },
  subject: { type: String, enum: LIBRARY_SUBJECTS, required: true },
  topic: { type: String, default: '', maxlength: 120 },
  objective: { type: String, required: true, maxlength: 1000 },
}, { timestamps: true });
schema.index({ framework: 1, subject: 1, code: 1 }, { unique: true });

export type IAcademicStandard = InferSchemaType<typeof schema>;
export const AcademicStandard = model('AcademicStandard', schema);
