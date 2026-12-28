import { LearningTip } from '../models/learningTip.model'
import { ParentsChild } from '../models/parentsChild.model'
import { User } from '../models/user.model'
import catchAsync from '../utils/catchAsync'
import sendResponse from '../utils/sendResponse'
import AppError from '../errors/AppError'
import httpStatus from 'http-status'
import { getPaginationParams, buildMetaPagination } from '../utils/pagination'
import { deliverFiles, uploadToCloudinary } from '../utils/cloudinary'
import {
  MAX_ATTACHMENTS,
  mergeAttachments,
  optionalText,
  parseDateField,
  parseIdList,
  parseJsonField,
  parseLinks,
  requiredTitle,
  uploadAttachments,
  uploadedFiles,
} from '../services/resourceContent.service'

// Newest first by the tip's own date, then by creation time.
const TIP_SORT = { tipDate: -1, created_at: -1 } as const

const authorType = (actor: any): 'administrator' | 'admin' | 'teacher' =>
  actor?.role === 'admin' ? 'admin' : actor?.role === 'administrator' ? 'administrator' : 'teacher'

const httpUrl = (value: unknown): string | undefined => {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new AppError(httpStatus.BAD_REQUEST, 'Enter a valid image link')
  const text = value.trim()
  if (!text) return ''
  if (!/^https?:\/\//i.test(text) || text.length > 2048) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Image links must start with http:// or https://')
  }
  return text
}

const imageList = (raw: unknown): string[] | undefined => {
  const value = parseJsonField(raw)
  if (value === undefined || value === null) return undefined
  const list = Array.isArray(value) ? value : [value]
  return list.map(httpUrl).filter((url): url is string => Boolean(url))
}

const sectionList = (raw: unknown) => {
  const value = parseJsonField(raw)
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) throw new AppError(httpStatus.BAD_REQUEST, 'Sections must be a list')
  return value
}

/** Body fields shared by create and update; undefined means "not sent". */
const tipFields = (body: any) => ({
  description: optionalText(body.description, 'Text', 20000),
  links: parseLinks(body.links),
  tipDate: parseDateField(body.tipDate ?? body.date, 'date'),
  img: imageList(body.img),
  imageUrl: httpUrl(body.imageUrl),
  sections: sectionList(body.sections),
})

const coverImage = async (req: any): Promise<string | undefined> => {
  const cover = req.file ?? uploadedFiles(req, 'image')[0]
  if (!cover) return undefined
  const uploaded = await uploadToCloudinary(cover.path)
  if (!uploaded) throw new AppError(httpStatus.BAD_GATEWAY, 'Image upload failed. Please retry.')
  return uploaded.secure_url
}

const withoutUndefined = (value: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined))

// CREATE: teachers (own school), administrators (own school) and admins.
export const createLearningTip = catchAsync(async (req, res) => {
  const actor = req.user as any
  const title = requiredTitle(req.body.title)
  const fields = tipFields(req.body)
  const files = uploadedFiles(req, 'files')
  if (files.length > MAX_ATTACHMENTS) {
    throw new AppError(httpStatus.BAD_REQUEST, `Attach at most ${MAX_ATTACHMENTS} files`)
  }
  const uploadedImage = await coverImage(req)
  const saved = await uploadAttachments(files)

  const newTip = await LearningTip.create({
    ...withoutUndefined(fields),
    title,
    // The author is always the signed-in user, never a body value.
    administratorId: actor._id,
    authorType: authorType(actor),
    schoolId: req.body.schoolId,
    imageUrl: uploadedImage ?? fields.imageUrl,
    tipDate: fields.tipDate ?? new Date(),
    links: fields.links ?? [],
    files: saved,
  })

  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: 'Learning tip created successfully',
    data: deliverFiles(newTip.toObject()),
  })
})

/*****************************
 * // GET BY ADMINISTRATORID *
 *****************************/
export const getLearningTipsByAdmin = catchAsync(async (req, res) => {
  const { administratorId } = req.query
  if (!administratorId) {
    throw new AppError(httpStatus.BAD_REQUEST, 'administratorId is required')
  }

  const { page, limit, skip } = getPaginationParams(req.query)

  const totalItems = await LearningTip.countDocuments({ administratorId })
  const tips = await LearningTip.find({ administratorId })
    .sort(TIP_SORT)
    .skip(skip)
    .limit(limit)
    .lean()

  const meta = await buildMetaPagination(totalItems, page, limit)

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Learning tips fetched successfully',
    data: {
      tips: deliverFiles(tips),
      meta,
    },
  })
})

/**********************
 * // GET BY SCHOOLID *
 **********************/
export const getLearningTipsBySchool = catchAsync(async (req, res) => {
  const { schoolId } = req.query
  if (!schoolId) {
    throw new AppError(httpStatus.BAD_REQUEST, 'schoolId is required')
  }

  const tips = await LearningTip.find({ schoolId }).sort(TIP_SORT).lean()

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Learning tips fetched successfully',
    data: deliverFiles(tips),
  })
})

/******************
 * // VIEW SINGLE *
 ******************/
export const getSingleLearningTip = catchAsync(async (req, res) => {
  const { id } = req.params

  const tip = await LearningTip.findById(id).lean()
  if (!tip) throw new AppError(httpStatus.NOT_FOUND, 'Learning tip not found')

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Learning tip fetched successfully',
    data: deliverFiles(tip),
  })
})

/*************
 * // UPDATE *
 *************/
export const updateLearningTip = catchAsync(async (req, res) => {
  const { id } = req.params
  const actor = req.user as any
  const current = await LearningTip.findById(id).select('files').lean()
  if (!current) throw new AppError(httpStatus.NOT_FOUND, 'Learning tip not found')

  const fields = tipFields(req.body)
  const updates: Record<string, unknown> = withoutUndefined(fields)
  if (req.body.title !== undefined) updates.title = requiredTitle(req.body.title)
  // Only the platform admin may move a tip to another school.
  if (actor?.role === 'admin' && req.body.schoolId) updates.schoolId = req.body.schoolId

  const remove = parseIdList(req.body.removeFiles)
  const files = uploadedFiles(req, 'files')
  if (remove.length || files.length) {
    // Check the limit before uploading anything.
    mergeAttachments(current.files as any, remove, files.map(() => ({ url: '', public_id: '', filename: '', mimeType: '' })))
    updates.files = mergeAttachments(current.files as any, remove, await uploadAttachments(files))
  }
  const uploadedImage = await coverImage(req)
  if (uploadedImage) updates.imageUrl = uploadedImage

  const updatedTip = await LearningTip.findByIdAndUpdate(id, updates, {
    new: true,
    runValidators: true,
  }).lean()

  if (!updatedTip)
    throw new AppError(httpStatus.NOT_FOUND, 'Learning tip not found')

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Learning tip updated successfully',
    data: deliverFiles(updatedTip),
  })
})

/**********************************************
 * // GET BY PARENT (aggregate across schools) *
 **********************************************/
export const getLearningTipsByParent = catchAsync(async (req, res) => {
  if (!req.user) {
    throw new AppError(httpStatus.UNAUTHORIZED, 'User not authenticated')
  }

  const parentId = req.user._id

  const relations = await ParentsChild.find({ parentId }).select('childId')
  const childIds = relations.map((r) => r.childId)

  const children = await User.find({ _id: { $in: childIds } }).select('schoolId')
  const uniqueSchoolIds = Array.from(
    new Set(
      children
        .map((c) => c.schoolId?.toString())
        .filter((id): id is string => Boolean(id))
    )
  )

  const tips = uniqueSchoolIds.length
    ? await LearningTip.find({ schoolId: { $in: uniqueSchoolIds } }).sort(TIP_SORT).lean()
    : []

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Learning tips fetched successfully',
    data: { tips: deliverFiles(tips) },
  })
})

/*************
 * // DELETE *
 *************/
export const deleteLearningTip = catchAsync(async (req, res) => {
  const { id } = req.params

  const deletedTip = await LearningTip.findByIdAndDelete(id)
  if (!deletedTip)
    throw new AppError(httpStatus.NOT_FOUND, 'Learning tip not found')

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Learning tip deleted successfully',
    data: deletedTip,
  })
})
