import { Model, Types } from 'mongoose'

export const RESULTS_MODES = ['teacher_review', 'immediate'] as const
export type ResultsMode = (typeof RESULTS_MODES)[number]

export interface IQuiz {
  _id?: Types.ObjectId
  teacherId: Types.ObjectId // reference to User
  classId: Types.ObjectId // reference to Class
  title: string
  description?: string
  image?: string
  time: number // duration in minutes
  status?: 'draft' | 'published'
  resultsMode?: ResultsMode
  // Teacher-attached PDFs, photos/screenshots and Word documents (max 10).
  attachments?: { url: string; public_id: string; filename: string; mimeType: string }[]
  created_at?: Date
  updated_at?: Date
  // Computed by list-endpoint aggregation (withQuestionCount); not persisted.
  questionCount?: number
}

// Static methods interface
export interface QuizModel extends Model<IQuiz> {
  findByTitle(title: string): Promise<IQuiz[]>
}
