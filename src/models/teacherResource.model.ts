import { Schema, model } from 'mongoose';
import { mediaCleanupPlugin } from '../utils/mediaCleanup.plugin';
import { attachmentsField, linksField } from '../services/resourceContent.service';

const schema = new Schema({
  // The author (a teacher, administrator or admin).
  teacherId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  // A class post; school-wide Homework Help posts (administrators/admins) use schoolId instead.
  classId: {
    type: Schema.Types.ObjectId, ref: 'Class', index: true,
    required: [function (this: any) { return !this.schoolId; }, 'Choose a class'],
  },
  schoolId: { type: Schema.Types.ObjectId, ref: 'School', index: true },
  homeworkId: { type: Schema.Types.ObjectId, ref: 'Homework', index: true },
  studentId: { type: Schema.Types.ObjectId, ref: 'User' },
  // 'homework_help' marks a post made from the Homework Help (+) form; legacy
  // rows have no section and count as homework help when tied to an assignment.
  section: { type: String, enum: ['homework_help', 'resource'] },
  title: { type: String, required: true, maxlength: 200 },
  // Written instructions / text.
  description: { type: String, default: '', maxlength: 20000 },
  // The automatically populated date shown with the post (defaults to today).
  resourceDate: { type: Date, default: Date.now },
  // Legacy single file / link (still readable on existing rows).
  file: { url: String, public_id: String, filename: String },
  link: { type: String, maxlength: 2000 },
  // Multiple PDFs, photos/screenshots and Word documents.
  files: attachmentsField('files to a homework help post'),
  // Videos (YouTube) and other links/educational resources.
  links: linksField(),
}, { timestamps: true });
schema.plugin(mediaCleanupPlugin, { model: 'TeacherResource' });
export const TeacherResource = model('TeacherResource', schema);
