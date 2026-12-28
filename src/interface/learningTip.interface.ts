import { Document, Model, Types } from 'mongoose'

export interface ILearningTipSection {
  title: string
  description?: string
  bulletPoints?: string[]
  imageUrls?: string[]
  footerText?: string
}

export interface ILearningTip extends Document {
  administratorId: Types.ObjectId
  img: string[]
  title: string
  description?: string
  schoolId: Types.ObjectId
  imageUrl?: string
  sections?: ILearningTipSection[]
  authorType?: 'administrator' | 'admin' | 'teacher'
  tipDate?: Date
  links?: { url: string; title?: string; kind: 'youtube' | 'link' }[]
  files?: { url: string; public_id: string; filename: string; mimeType: string }[]
  created_at?: Date
  updated_at?: Date
}


export interface LearningTipModel extends Model<ILearningTip> {
  findByUser(userId: string): Promise<ILearningTip[]>
}
