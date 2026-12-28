import { Document, Model, Types } from 'mongoose'

export interface IHomework extends Document {
  classId: Types.ObjectId
  userId: Types.ObjectId
  title: string
  description?: string
  dueDate?: Date
  file: any[]
  status?: "draft" | "published"
  pointsPossible?: number
  studentIds?: Types.ObjectId[]
  standards?: string[]
  archived: boolean
  kind?: 'assignment' | 'homework'
  lessonId?: Types.ObjectId | null
  assignedDate?: Date
  links?: { url: string; title?: string; kind: 'youtube' | 'link' }[]
  created_at?: Date
  updated_at?: Date
}

export interface HomeworkModel extends Model<IHomework> {
  findByClass(classId: string): Promise<IHomework[]>
  findByUser(userId: string): Promise<IHomework[]>
}
