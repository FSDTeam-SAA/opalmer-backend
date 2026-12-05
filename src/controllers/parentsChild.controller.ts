import { activeAccount } from '../services/access.service';
import crypto from "node:crypto";
import { GuardianInvitation } from "../models/guardianInvitation.model";
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import { User } from '../models/user.model'
import { ParentsChild } from '../models/parentsChild.model'
import { StuAssignToClass } from '../models/stuAssignToClass.model'
import { averageOf, collectGrades } from '../services/gradeAverage.service'
import AppError from '../errors/AppError'
import catchAsync from '../utils/catchAsync'
import sendResponse from '../utils/sendResponse'
import httpStatus from 'http-status'
import { canMessageUser } from '../utils/chatAccess'

export const childProgress = (results: { percentage?: unknown }[]) => {
  const percentages = results.map(result => result.percentage).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (!percentages.length) return { progress: null, tagText: 'Awaiting grades' };
  const progress = Number((percentages.reduce((sum, value) => sum + value, 0) / percentages.length / 100).toFixed(2));
  return { progress, tagText: progress >= 0.9 ? 'Excellent' : progress >= 0.75 ? 'Good' : progress >= 0.5 ? 'Fair' : 'Needs Work' };
};

/*****************
 * CREATE RELATION
 *****************/
export const createParentsChild = catchAsync(
  async (req: Request, res: Response) => {
    const authUser = req.user as any
    const parentId = authUser?._id?.toString()
    let { childId } = req.body
    const denied = () => new AppError(403, 'Unable to link student. Check your student ID and school invitation.');
    if (typeof childId !== 'string' || typeof req.body.invitationCode !== 'string' ||
        !req.body.invitationCode.trim() || !authUser?.email) throw denied();

    if (!parentId || !childId) {
      throw new AppError(400, 'childId is required.')
    }

    // If childId is not a valid MongoDB ObjectId, attempt to find user by custom 'Id' string
    if (!mongoose.Types.ObjectId.isValid(childId)) {
      const student = await User.findOne({ Id: childId })
      if (!student) {
        throw denied()
      }
      childId = student._id
    }

    const parent = await User.findById(parentId).select('_id type isActive state schoolId')
    if (!parent || parent.type !== 'parent' || !activeAccount(parent)) {
      throw new AppError(
        httpStatus.FORBIDDEN,
        'Only active parent accounts can create parent-child relations'
      )
    }

    const childUser = await User.findById(childId).select('_id type isActive state schoolId')
    if (!childUser || childUser.type !== 'student' || !activeAccount(childUser)) {
      throw denied()
    }

    if (
      parent.schoolId &&
      childUser.schoolId &&
      parent.schoolId.toString() !== childUser.schoolId.toString()
    ) {
      throw denied()
    }

    // Prevent duplicate relation
    const existing = await ParentsChild.findOne({ parentId, childId })
    if (existing) {
      throw new AppError(409, 'Relation already exists.')
    }

    const codeHash = crypto.createHash('sha256').update(String(req.body.invitationCode ?? '').trim().toUpperCase()).digest('hex');
    const invitation = await GuardianInvitation.findOneAndUpdate({ childId, codeHash, parentEmail: String(authUser.email ?? '').trim().toLowerCase(), expiresAt: { $gt: new Date() }, usedAt: { $exists: false } }, { $set: { usedAt: new Date(), usedBy: parentId } }, { new: true });
    if (!invitation) throw denied();
    const relation = await ParentsChild.findOneAndUpdate({ parentId, childId }, { $setOnInsert: { parentId, childId } }, { new: true, upsert: true })

    sendResponse(res, {
      statusCode: 201,
      success: true,
      message: 'Parent-Child relation created successfully',
      data: relation,
    })
  }
)

/*****************
 * DELETE RELATION
 *****************/
export const deleteParentsChild = catchAsync(
  async (req: Request, res: Response) => {
    const authUser = req.user as any
    const { id } = req.params

    const relation = await ParentsChild.findById(id)
    if (!relation) {
      throw new AppError(404, 'Relation not found.')
    }

    if (authUser?._id?.toString() !== relation.parentId.toString()) {
      throw new AppError(
        httpStatus.FORBIDDEN,
        'You can only delete your own parent-child relations'
      )
    }

    await ParentsChild.findByIdAndDelete(id)

    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Relation deleted successfully',
    })
  }
)

/***********************
 * GET CHILDREN BY PARENT
 ***********************/
export const getChildrenByParentId = catchAsync(
  async (req: Request, res: Response) => {
    const authUser = req.user as any
    const { parentId } = req.params

    if (authUser?._id?.toString() !== parentId.toString()) {
      throw new AppError(
        httpStatus.FORBIDDEN,
        'You can only view your own children'
      )
    }

    const children = await ParentsChild.find({ parentId }).populate(
      'childId',
      'username Id email age gradeLevel avatar'
    )
    const validChildren = children.filter((relation: any) => relation.childId)

    // Calculate progress and tagText for each child
    const enhancedChildren = await Promise.all(
      validChildren.map(async (relation: any) => {
        let childData = relation.childId;
        if (childData && childData._id) {
          // Released assignment and assessment grades, averaged together.
          const classIds = await StuAssignToClass.find({ studentId: childData._id }).distinct('classId')
          const { items } = await collectGrades({ studentIds: [childData._id], classIds })
          const average = averageOf(items)
          const quizResults = average === null ? [] : [{ percentage: average }]

          const relationObj = relation.toObject();
          return {
            ...relationObj,
            childId: {
              ...relationObj.childId,
              ...childProgress(quizResults)
            }
          };
        }
        return relation;
      })
    );

    sendResponse(res, {
      statusCode: 200,
      success: true,
      data: { children: enhancedChildren, count: enhancedChildren.length },
    })
  }
)

/**********************
 * GET PARENTS BY CHILD
 **********************/
export const getParentsByChildId = catchAsync(
  async (req: Request, res: Response) => {
    const authUser = req.user as any
    const { childId } = req.params

    const requesterType = authUser?.type
    if (!requesterType) {
      throw new AppError(httpStatus.UNAUTHORIZED, 'User not authenticated')
    }

    if (requesterType === 'student' && authUser._id.toString() !== childId) {
      throw new AppError(
        httpStatus.FORBIDDEN,
        'Students can only view their own parents'
      )
    }

    if (requesterType === 'parent') {
      const ownRelation = await ParentsChild.exists({
        parentId: authUser._id,
        childId,
      })
      if (!ownRelation) {
        throw new AppError(
          httpStatus.FORBIDDEN,
          'Parents can only view parent data for their own children'
        )
      }
    }

    if (requesterType === 'teacher') {
      const access = await canMessageUser(authUser._id.toString(), childId)
      if (!access.allowed) {
        throw new AppError(
          httpStatus.FORBIDDEN,
          "Teachers can only view parents for students from their own classes"
        )
      }
    }

    const parents = await ParentsChild.find({ childId }).populate(
      'parentId',
      'username email role avatar'
    )

    sendResponse(res, {
      statusCode: 200,
      success: true,
      data: { parents, count: parents.length },
    })
  }
)
