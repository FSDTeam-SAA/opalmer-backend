import { mediaCleanupPlugin } from '../utils/mediaCleanup.plugin';
import mongoose, { Schema } from 'mongoose'
import { IQuiz, QuizModel, RESULTS_MODES } from '../interface/quiz.interface'
import { attachmentsField } from '../services/resourceContent.service'

const quizSchema: Schema<IQuiz> = new Schema(
  {
    teacherId: { type: Schema.Types.ObjectId, ref: 'User', required: true }, // who created it
    classId: { type: Schema.Types.ObjectId, ref: 'Class', required: true },
    title: { type: String, required: true },
    description: { type: String, default: '' },
    image: { type: String, default: '' },
    // Duration of the quiz in minutes; surfaced to the student UI as
    // "{count} Questions · {time} min".
    time: { type: Number, default: 5, min: 1 },
    status: {
      type: String,
      enum: ['draft', 'published'],
      default: 'draft',
    },
    // 'immediate' releases the auto-graded score to the student on submit;
    // 'teacher_review' keeps it pending until the teacher reviews/releases it.
    resultsMode: {
      type: String,
      enum: RESULTS_MODES,
      default: 'teacher_review',
    },
    // PDFs, photos/screenshots and Word documents shown with the assessment.
    attachments: attachmentsField('files to an assessment'),
  },
  { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
)

quizSchema.statics.findByTitle = async function (title: string) {
  return await this.find({ title: { $regex: title, $options: 'i' } })
}

quizSchema.plugin(mediaCleanupPlugin, { model: 'Quiz' });

export const Quiz = mongoose.model<IQuiz, QuizModel>('Quiz', quizSchema)
