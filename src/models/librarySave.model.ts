import { InferSchemaType, Schema, model } from 'mongoose';

// "My Library": a person's own bookmarks. The resource itself is not copied.
const schema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  resourceId: { type: Schema.Types.ObjectId, ref: 'LibraryResource', required: true, index: true },
}, { timestamps: true });
schema.index({ userId: 1, resourceId: 1 }, { unique: true });

export type ILibrarySave = InferSchemaType<typeof schema>;
export const LibrarySave = model('LibrarySave', schema);
