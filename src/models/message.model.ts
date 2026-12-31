import { mediaCleanupPlugin } from '../utils/mediaCleanup.plugin';
import mongoose, { Schema } from 'mongoose'
import { IMessage, MessageModel } from '../interface/message.interface'

const messageSchema: Schema<IMessage> = new Schema(
  {
    roomId: { type: Schema.Types.ObjectId, ref: 'Room', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    message: { type: String, default: '' },
    file: {
      type: [
        {
          filename: { type: String, required: true },
          url: { type: String, required: true },
          public_id: { type: String, default: '' },
          uploadedAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
    },
    ans: { type: String, default: '' },
    status: { type: String, enum: ['sent', 'delivered', 'read'], default: 'sent' },
    readBy: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    isEdited: { type: Boolean, default: false },
    isDeleted: { type: Boolean, default: false },
    deletedAt: { type: Date },
    // Admin-only audit trail: the text before each edit. Never sent to participants.
    editHistory: {
      type: [
        {
          message: { type: String, default: '' },
          editedAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
      select: false,
    },
    // Cached machine translations of `message`, keyed by language code.
    translations: { type: Map, of: String, default: undefined, select: false },
    // Language the message was written in, as detected when it was translated.
    detectedLanguage: { type: String, default: undefined, select: false },
    // Set when the sender translated their draft before sending: what they typed.
    originalText: { type: String, default: undefined, maxlength: 5000 },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
)

messageSchema.plugin(mediaCleanupPlugin, { model: 'Message' });

export const Message = mongoose.model<IMessage, MessageModel>(
  'Message',
  messageSchema
)
