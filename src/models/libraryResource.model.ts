import { InferSchemaType, Schema, model } from 'mongoose';
import { EXEMPLAR_KINDS, EXEMPLAR_LEVELS, LANGUAGE_LEVELS, LIBRARY_AUDIENCE, LIBRARY_FRAMEWORKS, LIBRARY_GRADES, LIBRARY_STATUS, LIBRARY_SUBJECTS, LIBRARY_SUPPORTS, LIBRARY_TYPES, LIBRARY_VISIBILITY, SUPPORT_ITEMS } from '../constants/library';
import { attachmentsField, linksField } from '../services/resourceContent.service';
import { mediaCleanupPlugin } from '../utils/mediaCleanup.plugin';

// Practice questions are for self-checking and never count toward a grade.
const questionSchema = new Schema({
  question: { type: String, required: true, maxlength: 1000 },
  options: { type: [String], default: [] },
  // Index into options; empty for an open question.
  answer: { type: Number, min: 0, max: 5 },
  sampleAnswer: { type: String, default: '', maxlength: 2000 },
}, { _id: false });

const schema = new Schema({
  title: { type: String, required: true, maxlength: 200 },
  description: { type: String, default: '', maxlength: 2000 },
  grades: { type: [{ type: String, enum: LIBRARY_GRADES }], required: true, validate: { validator: (v: unknown[]) => v.length > 0, message: 'Choose at least one grade' } },
  subject: { type: String, enum: LIBRARY_SUBJECTS, required: true },
  topic: { type: String, default: '', maxlength: 120 },
  framework: { type: String, enum: ['', ...LIBRARY_FRAMEWORKS], default: '' },
  standard: { type: String, default: '', maxlength: 120 },
  // What students should know and be able to do. Shared by all six exemplar tabs.
  objective: { type: String, default: '', maxlength: 1000 },
  type: { type: String, enum: LIBRARY_TYPES, required: true },
  exemplarKind: { type: String, enum: ['', ...EXEMPLAR_KINDS], default: '' },
  exemplarLevel: { type: String, enum: ['', ...EXEMPLAR_LEVELS], default: '' },
  // Sections of "Student Support & Differentiation" this belongs to.
  supports: { type: [{ type: String, enum: LIBRARY_SUPPORTS }], default: [], index: true },
  supportItems: { type: [{ type: String, enum: SUPPORT_ITEMS }], default: [] },
  languageLevels: { type: [{ type: String, enum: LANGUAGE_LEVELS }], default: [] },
  // The exemplar this worksheet, rubric, lesson plan... goes with.
  relatedTo: { type: Schema.Types.ObjectId, ref: 'LibraryResource', default: null },
  language: { type: String, default: 'en' },
  audience: { type: [{ type: String, enum: LIBRARY_AUDIENCE }], default: [...LIBRARY_AUDIENCE] },
  links: linksField(),
  files: attachmentsField('files to a resource'),
  body: { type: String, default: '', maxlength: 30000 },
  questions: { type: [questionSchema], default: [], validate: { validator: (v: unknown[]) => v.length <= 40, message: 'Add at most 40 questions' } },
  // A worked example of strong work, shown behind a "Show exemplar" button.
  exemplar: { type: String, default: '', maxlength: 10000 },
  provider: { type: String, default: '', maxlength: 200 },
  license: { type: String, default: '', maxlength: 200 },
  visibility: { type: String, enum: LIBRARY_VISIBILITY, default: 'everyone' },
  schoolId: { type: Schema.Types.ObjectId, ref: 'School', default: null },
  featured: { type: Boolean, default: false },
  status: { type: String, enum: LIBRARY_STATUS, default: 'draft' },
  reviewNote: { type: String, default: '', maxlength: 1000 },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  linkStatus: { type: String, enum: ['unchecked', 'ok', 'broken', 'unknown'], default: 'unchecked' },
  linkCheckedAt: Date,
  linkProblems: { type: [String], default: [] },
}, { timestamps: true });
schema.index({ status: 1, subject: 1, grades: 1, featured: -1, createdAt: -1 });
schema.index({ type: 1, framework: 1, standard: 1, exemplarKind: 1 });
schema.plugin(mediaCleanupPlugin, { model: 'LibraryResource' });

export type ILibraryResource = InferSchemaType<typeof schema>;
export const LibraryResource = model('LibraryResource', schema);
