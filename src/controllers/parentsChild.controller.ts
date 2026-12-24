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

/** Invitation codes are emailed as 12 upper-case hex characters. Parents may
 * paste them with spaces, line breaks, dashes or in lower case. */
export const normalizeInvitationCode = (value: unknown) =>
  String(value ?? '').replace(/[\s-]+/g, '').toUpperCase();

export const hashInvitationCode = (value: unknown) =>
  crypto.createHash('sha256').update(normalizeInvitationCode(value)).digest('hex');

/** Student IDs never contain whitespace; strip what copy/paste adds. */
export const normalizeStudentId = (value: unknown) =>
  typeof value === 'string' ? value.replace(/\s+/g, '') : '';

export const LINK_MESSAGES = {
  missingStudentId: 'Enter the Student ID from your invitation email.',
  missingCode: 'Enter the invitation code from your invitation email.',
  wrongCode: 'That invitation code is not correct. Check the code in your invitation email and try again.',
  otherEmail: 'This invitation was sent to a different email address. Sign in with the email address that received the invitation, or ask the school to send a new one.',
  wrongStudent: 'The Student ID does not match this invitation. Check the Student ID in your invitation email and try again.',
  used: 'This invitation code has already been used. Ask the school to send you a new invitation.',
  expired: 'This invitation has expired. Ask the school to send you a new invitation.',
  alreadyLinked: 'This student is already linked to your account.',
  unavailable: 'This student cannot be linked right now. Please contact the school.',
} as const;

/*****************
 * CREATE RELATION
 *****************/
// A parent links a student with the Student ID and the single-use code the
// school emailed them. Specific errors are only returned once the parent has
// proved they hold a real invitation code (48 random bits), so a wrong code
// never reveals whether a Student ID exists.
export const createParentsChild = catchAsync(
  async (req: Request, res: Response) => {
    const authUser = req.user as any
    const parentId = authUser?._id?.toString()
    const studentId = normalizeStudentId(req.body?.childId)
    const code = normalizeInvitationCode(typeof req.body?.invitationCode === 'string' ? req.body.invitationCode : '')
    if (!studentId) throw new AppError(400, LINK_MESSAGES.missingStudentId)
    if (!code) throw new AppError(400, LINK_MESSAGES.missingCode)

    const parent = parentId ? await User.findById(parentId).select('_id type isActive state schoolId email') : null
    if (!parent || parent.type !== 'parent' || !activeAccount(parent)) {
      throw new AppError(
        httpStatus.FORBIDDEN,
        'Only active parent accounts can create parent-child relations'
      )
    }
    const parentEmail = String((parent as any).email ?? authUser?.email ?? '').trim().toLowerCase()

    const student = mongoose.Types.ObjectId.isValid(studentId)
      ? { _id: studentId }
      : await User.findOne({ Id: studentId, type: 'student' })
    const childId = student?._id?.toString()

    if (childId && await ParentsChild.findOne({ parentId, childId })) {
      throw new AppError(409, LINK_MESSAGES.alreadyLinked)
    }

    const invitation: any = await GuardianInvitation.findOne({ codeHash: hashInvitationCode(code) })
    if (!invitation) throw new AppError(400, LINK_MESSAGES.wrongCode)
    if (!parentEmail || String(invitation.parentEmail ?? '').trim().toLowerCase() !== parentEmail) {
      throw new AppError(403, LINK_MESSAGES.otherEmail)
    }
    if (!childId || String(invitation.childId) !== childId) throw new AppError(400, LINK_MESSAGES.wrongStudent)
    if (invitation.usedAt) throw new AppError(409, LINK_MESSAGES.used)
    if (!(new Date(invitation.expiresAt).getTime() > Date.now())) throw new AppError(410, LINK_MESSAGES.expired)

    const childUser = await User.findById(childId).select('_id type isActive state schoolId')
    if (
      !childUser || childUser.type !== 'student' || !activeAccount(childUser) ||
      (parent.schoolId && childUser.schoolId && parent.schoolId.toString() !== childUser.schoolId.toString())
    ) {
      throw new AppError(403, LINK_MESSAGES.unavailable)
    }

    // Claim the invitation atomically so two devices cannot both use it.
    const claimed = await GuardianInvitation.findOneAndUpdate(
      { _id: invitation._id, usedAt: { $exists: false }, expiresAt: { $gt: new Date() } },
      { $set: { usedAt: new Date(), usedBy: parentId } },
      { new: true }
    )
    if (!claimed) throw new AppError(409, LINK_MESSAGES.used)
    const relation = await ParentsChild.findOneAndUpdate({ parentId, childId }, { $setOnInsert: { parentId, childId } }, { new: true, upsert: true })

    sendResponse(res, {
      statusCode: 201,
      success: true,
      message: 'Student linked successfully',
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
