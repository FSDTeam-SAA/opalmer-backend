import { Schema, model } from 'mongoose';
import { MAX_ATTACHMENTS } from '../services/resourceContent.service';
import { mediaCleanupPlugin } from '../utils/mediaCleanup.plugin';

// PDFs, images/screenshots, Office documents, audio files and voice notes.
export const announcementAttachmentSchema = new Schema({
  url: { type: String, required: true },
  public_id: { type: String, default: '' },
  filename: { type: String, default: '', maxlength: 300 },
  kind: { type: String, enum: ['image', 'pdf', 'document', 'audio'], required: true },
  mimeType: { type: String, default: '', maxlength: 200 },
  size: { type: Number, default: 0, min: 0 },
  durationSec: { type: Number, min: 0, max: 60 * 60 },
}, { _id: false });

const schema = new Schema({
  teacherId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  classId: { type: Schema.Types.ObjectId, ref: 'Class', required: true, index: true },
  title: { type: String, required: true, maxlength: 200 },
  message: { type: String, required: true, maxlength: 10000 },
  notifyStudent: { type: Boolean, default: true },
  notifyParent: { type: Boolean, default: true },
  deliveryStatus: { type: String, enum: ['pending', 'sent', 'failed'], default: 'pending' },
  // Cached translations keyed by language code: { title, message, sourceLang }.
  translations: { type: Map, of: new Schema({ title: String, message: String, sourceLang: String }, { _id: false }), default: undefined, select: false },
  attachments: {
    type: [announcementAttachmentSchema],
    default: [],
    validate: {
      validator: (value: unknown[]) => !value || value.length <= MAX_ATTACHMENTS,
      message: `Attach at most ${MAX_ATTACHMENTS} files`,
    },
  },
}, { timestamps: true });
schema.plugin(mediaCleanupPlugin, { model: 'Announcement' });
export const Announcement = model('Announcement', schema);
