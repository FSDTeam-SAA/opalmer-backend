import { Document, Model, Types } from "mongoose";

export interface ILesson extends Document {
  studentId?: Types.ObjectId;
  title: string;
  teacherId: Types.ObjectId;
  classId: Types.ObjectId;
  lessonDate?: Date;
  standard?: string;
  objective?: string;
  summary?: string;
  note?: string;
  document: { public_id: string; url: string };
  isArchived: boolean;
}

export interface LessonModel extends Model<ILesson> {
  findByClass(classId: string): Promise<ILesson[]>;
}
