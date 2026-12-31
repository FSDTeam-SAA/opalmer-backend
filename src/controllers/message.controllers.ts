import { createNotification } from "../sockets/notification.service";
import { Request, Response } from 'express'
import httpStatus from 'http-status'
import { Message } from '../models/message.model'
import catchAsync from '../utils/catchAsync'
import AppError from '../errors/AppError'
import mongoose from 'mongoose'
import { emitToRoom, emitToRoomMembers } from '../services/realtime.service'
import { deliverFiles, uploadToCloudinary } from '../utils/cloudinary'
import { canAccessRoom } from '../utils/chatAccess'
import { Room } from '../models/room.model'
import { DELETED_PLACEHOLDER, toParticipantMessage, toParticipantMessages } from '../utils/messageView'

/***************
 * CREATE MESSAGE
 ***************/
export const createMessage = catchAsync(async (req: Request, res: Response) => {
  const authUser = req.user as any
  const { message, roomId } = req.body
  const files = (req.files as Express.Multer.File[]) || []

  if (!authUser?._id) {
    throw new AppError(httpStatus.UNAUTHORIZED, 'User not authenticated')
  }

  if (!mongoose.Types.ObjectId.isValid(roomId)) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Invalid room ID')
  }

  const accessibleRoom = await canAccessRoom(authUser._id.toString(), roomId)
  if (accessibleRoom.isBlocked || accessibleRoom.blockedBy?.length) {
    throw new AppError(httpStatus.FORBIDDEN, 'Messaging is blocked in this conversation')
  }
  if (message !== undefined && typeof message !== 'string') {
    throw new AppError(httpStatus.BAD_REQUEST, 'Message must be text')
  }
  if (!message?.trim() && !files.length) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Add a message or an attachment')
  }
  if (message?.length > 5000) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Message cannot exceed 5000 characters')
  }

  // Present when the sender translated their draft; both versions stay readable.
  const originalText = typeof req.body.originalText === 'string' ? req.body.originalText.trim() : ''
  if (originalText.length > 5000) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Message cannot exceed 5000 characters')
  }

  // Upload all files to Cloudinary
  const fileData = await Promise.all(
    files.map(async (file) => {
      const result = await uploadToCloudinary(file.path)
      if (!result) throw new AppError(502, 'Attachment upload failed. Please try again.')
      if (result) {
        return {
          filename: file.originalname,
          url: result.secure_url,
          public_id: result.public_id, // save this if you want to support deletion
          uploadedAt: new Date(),
        }
      }
    })
  )

  const newMessage = await Message.create({
    message: message?.trim(),
    roomId,
    userId: authUser._id,
    file: fileData.filter(Boolean), // remove nulls
    ...(originalText && originalText !== message?.trim() ? { originalText } : {}),
  })

  await Room.findByIdAndUpdate(roomId, {
    lastMessageId: newMessage._id,
    lastMessage: message?.trim() || (fileData.length > 0 ? 'Attachment' : ''),
    lastMessageAt: new Date()
  })

  const deliveredMessage = deliverFiles(toParticipantMessage(newMessage))
  emitToRoomMembers(roomId, accessibleRoom.participants.map(participant => String(participant.userId)), 'newMessage', deliveredMessage)
  const room = await Room.findById(roomId);
  let notificationWarning;
  try {
    await Promise.all((room?.participants ?? []).filter(p => String(p.userId) !== String(authUser._id)).map(p => createNotification({ to: p.userId, type: 'message', id: roomId, message: 'You have a new message.', eventKey: 'message:' + newMessage._id })));
  } catch { notificationWarning = 'Message sent, but some notifications could not be delivered.'; }

  res.status(httpStatus.CREATED).json({
    success: true,
    message: 'Message created',
    data: deliveredMessage,
    notificationWarning,
  })
})

/***************
 * GET MESSAGES BY ROOM (Paginated)
 ***************/
export const getMessagesByRoom = catchAsync(
  async (req: Request, res: Response) => {
    const authUser = req.user as any
    const { roomId } = req.params
    const page = parseInt(req.query.page as string) || 1
    const limit = parseInt(req.query.limit as string) || 10

    if (!authUser?._id) {
      throw new AppError(httpStatus.UNAUTHORIZED, 'User not authenticated')
    }

    if (!mongoose.Types.ObjectId.isValid(roomId)) {
      throw new AppError(httpStatus.BAD_REQUEST, 'Invalid room ID')
    }

    await canAccessRoom(authUser._id.toString(), roomId)

    const messages = await Message.find({ roomId })
      .sort({ created_at: -1 })
      .skip((page - 1) * limit)
      .limit(limit)

    const total = await Message.countDocuments({ roomId })

    res.status(httpStatus.OK).json({
      success: true,
      message: 'Messages fetched',
      data: deliverFiles(toParticipantMessages(messages)),
      meta: {
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        total,
      },
    })
  }
)

/***************
 * UPDATE MESSAGE
 * The previous text is kept in the admin-only `editHistory`.
 ***************/
export const updateMessage = catchAsync(async (req: Request, res: Response) => {
  const authUser = req.user as any
  const { messageId } = req.params
  const { message } = req.body ?? {}

  if (!authUser?._id) {
    throw new AppError(httpStatus.UNAUTHORIZED, 'User not authenticated')
  }
  if (!mongoose.Types.ObjectId.isValid(messageId)) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Invalid message ID')
  }

  const existing = await Message.findById(messageId)
  if (!existing) {
    throw new AppError(httpStatus.NOT_FOUND, 'Message not found')
  }

  if (existing.userId.toString() !== authUser._id.toString()) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      'You can only edit your own messages'
    )
  }
  if (existing.isDeleted) {
    throw new AppError(httpStatus.BAD_REQUEST, 'A deleted message cannot be edited')
  }
  if (typeof message !== 'string') {
    throw new AppError(httpStatus.BAD_REQUEST, 'Message must be text')
  }
  const text = message.trim()
  if (!text && !existing.file?.length) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Message cannot be empty')
  }
  if (text.length > 5000) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Message cannot exceed 5000 characters')
  }

  // Nothing changed: no history entry, no "Edited" badge.
  if (text === (existing.message ?? '')) {
    res.status(httpStatus.OK).json({
      success: true,
      message: 'Message updated',
      data: deliverFiles(toParticipantMessage(existing)),
    })
    return
  }

  const updated = await Message.findOneAndUpdate(
    { _id: messageId, isDeleted: { $ne: true } },
    {
      $set: { message: text, isEdited: true },
      $push: { editHistory: { message: existing.message ?? '', editedAt: new Date() } },
      // Cached translations belong to the old text.
      $unset: { translations: 1, detectedLanguage: 1, originalText: 1 },
    },
    { new: true }
  )
  if (!updated) {
    throw new AppError(httpStatus.BAD_REQUEST, 'A deleted message cannot be edited')
  }

  await Room.updateOne(
    { _id: existing.roomId, lastMessageId: existing._id },
    { $set: { lastMessage: text || 'Attachment' } }
  )

  res.status(httpStatus.OK).json({
    success: true,
    message: 'Message updated',
    data: deliverFiles(toParticipantMessage(updated)),
  })
})

/***************
 * DELETE MESSAGE
 * Soft delete: text and files stay in the database for admin review;
 * participants only ever receive a "deleted" placeholder.
 ***************/
export const deleteMessage = catchAsync(async (req: Request, res: Response) => {
  const authUser = req.user as any
  const { messageId } = req.params

  if (!authUser?._id) {
    throw new AppError(httpStatus.UNAUTHORIZED, 'User not authenticated')
  }
  if (!mongoose.Types.ObjectId.isValid(messageId)) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Invalid message ID')
  }

  const existing = await Message.findById(messageId)
  if (!existing) {
    throw new AppError(httpStatus.NOT_FOUND, 'Message not found')
  }

  if (existing.userId.toString() !== authUser._id.toString()) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      'You can only delete your own messages'
    )
  }

  // Deleting twice is harmless and keeps the original deletion time.
  const deleted = existing.isDeleted
    ? existing
    : (await Message.findOneAndUpdate(
        { _id: messageId, isDeleted: { $ne: true } },
        { $set: { isDeleted: true, deletedAt: new Date() } },
        { new: true }
      )) ?? existing

  await Room.updateOne(
    { _id: existing.roomId, lastMessageId: existing._id },
    { $set: { lastMessage: DELETED_PLACEHOLDER } }
  )

  res.status(httpStatus.OK).json({
    success: true,
    message: 'Message deleted',
    data: toParticipantMessage({ ...plainMessage(deleted), isDeleted: true }),
  })
})

const plainMessage = (value: any) =>
  value && typeof value.toObject === 'function' ? value.toObject() : { ...value }
