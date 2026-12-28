import { mediaCleanupPlugin } from '../utils/mediaCleanup.plugin';
import mongoose, { Schema } from 'mongoose'
import {
  ILearningTip,
  ILearningTipSection,
  LearningTipModel,
} from '../interface/learningTip.interface'
import { attachmentsField, linksField } from '../services/resourceContent.service'

const learningTipSectionSchema = new Schema<ILearningTipSection>(
  {
    title: { type: String, required: true },
    description: { type: String },
    bulletPoints: [{ type: String }],
    imageUrls: [{ type: String }],
    footerText: { type: String },
  },
  { _id: false }
)

const learningTipSchema: Schema<ILearningTip> = new Schema(
  {
    // The author: an administrator, admin or teacher of the school.
    administratorId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    authorType: { type: String, enum: ['administrator', 'admin', 'teacher'], default: 'administrator' },
    img: [{ type: String }],
    title: { type: String, required: true },
    description: { type: String },
    schoolId: { type: Schema.Types.ObjectId, ref: 'School', required: true },
    imageUrl: { type: String },
    sections: { type: [learningTipSectionSchema], default: undefined },
    // The automatically populated date shown with the tip (defaults to today).
    tipDate: { type: Date, default: Date.now },
    // Videos (YouTube) and other links/educational resources.
    links: linksField(),
    // PDFs, photos/screenshots and Word documents.
    files: attachmentsField('files to a learning tip'),
  },
  { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
)
learningTipSchema.plugin(mediaCleanupPlugin, { model: 'LearningTip' });

export const LearningTip = mongoose.model<ILearningTip, LearningTipModel>(
  'LearningTip',
  learningTipSchema
)
