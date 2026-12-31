import { Request, Response } from 'express'
import mongoose from 'mongoose'
import httpStatus from 'http-status'
import catchAsync from '../utils/catchAsync'
import AppError from '../errors/AppError'
import { Room } from '../models/room.model'
import { Message } from '../models/message.model'
import { User } from '../models/user.model'
import { deliverFiles } from '../utils/cloudinary'

/*
 * Read-only chat monitoring for Admin (all schools) and school administrators.
 * Client: "parents should not see child's chat with teacher, only admin can see
 * such" and "we can see past messages even if a participant deletes".
 *
 * Administrator scope: a conversation is visible only when EVERY participant
 * belongs to the administrator's school or is a platform Admin, and at least
 * one participant belongs to the school. A room with anyone from another
 * school (or a participant whose account no longer exists) is out of scope.
 * Out-of-scope rooms answer 404 so their existence is not revealed.
 *
 * Nothing here writes: messages are not marked read and nobody is notified.
 */

const PARTICIPANT_FIELDS = 'username email Id role type avatar schoolId'
const SENDER_FIELDS = 'username role type avatar'

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const pageParams = (query: any, defaultLimit: number) => {
  const page = Math.max(1, parseInt(String(query.page ?? '')) || 1)
  const limit = Math.min(100, Math.max(1, parseInt(String(query.limit ?? '')) || defaultLimit))
  return { page, limit, skip: (page - 1) * limit }
}

const administratorSchool = (actor: any) => {
  if (actor?.role === 'admin') return null
  if (actor?.role !== 'administrator' || !actor.schoolId) {
    throw new AppError(httpStatus.FORBIDDEN, 'Chat monitoring is limited to Admin and school administrators')
  }
  return String(actor.schoolId?._id ?? actor.schoolId)
}

/** The scoping rule, applied to already-loaded participant accounts. */
export const participantsInScope = (actor: any, participants: any[], expectedCount?: number) => {
  const schoolId = administratorSchool(actor)
  if (!schoolId) return true
  if (!participants.length) return false
  if (expectedCount !== undefined && participants.length < expectedCount) return false
  const inSchool = (user: any) => user?.schoolId && String(user.schoolId?._id ?? user.schoolId) === schoolId
  return participants.every(user => user && (inSchool(user) || user.role === 'admin')) &&
    participants.some(inSchool)
}

/** Mongo filter of the rooms an actor may monitor. */
export const monitorRoomFilter = async (actor: any): Promise<Record<string, any>> => {
  const schoolId = administratorSchool(actor)
  if (!schoolId) return {}
  const school = new mongoose.Types.ObjectId(schoolId)
  const [schoolUsers, platformAdmins] = await Promise.all([
    User.find({ schoolId: school }).distinct('_id'),
    User.find({ role: 'admin' }).distinct('_id'),
  ])
  return {
    'participants.userId': { $in: schoolUsers },
    participants: { $not: { $elemMatch: { userId: { $nin: [...schoolUsers, ...platformAdmins] } } } },
  }
}

const participantView = (user: any) => ({
  _id: user._id,
  name: user.username ?? '',
  email: user.email ?? '',
  userId: user.Id ?? '',
  role: user.role ?? 'user',
  type: user.type ?? null,
  image: user.avatar?.url ?? '',
  schoolId: user.schoolId ?? null,
})

const roomView = (room: any, counts?: { total: number; deleted: number; edited: number }) => ({
  _id: room._id,
  name: room.name ?? '',
  type: room.type,
  avatar: room.avatar ?? '',
  isBlocked: Boolean(room.isBlocked),
  participants: (room.participants ?? [])
    .map((participant: any) => participant.userId)
    .filter((user: any) => user && typeof user === 'object' && user._id)
    .map(participantView),
  lastMessage: room.lastMessage ?? '',
  lastMessageAt: room.lastMessageAt ?? null,
  messageCount: counts?.total ?? 0,
  deletedCount: counts?.deleted ?? 0,
  editedCount: counts?.edited ?? 0,
  createdAt: room.created_at ?? null,
})

const messageCounts = async (roomIds: any[]) => {
  if (!roomIds.length) return new Map<string, { total: number; deleted: number; edited: number }>()
  const rows = await Message.aggregate([
    { $match: { roomId: { $in: roomIds } } },
    {
      $group: {
        _id: '$roomId',
        total: { $sum: 1 },
        deleted: { $sum: { $cond: [{ $eq: ['$isDeleted', true] }, 1, 0] } },
        edited: { $sum: { $cond: [{ $eq: ['$isEdited', true] }, 1, 0] } },
      },
    },
  ])
  return new Map(rows.map((row: any) => [String(row._id), { total: row.total, deleted: row.deleted, edited: row.edited }]))
}

/** GET /chat-monitor/rooms?q=&type=&page=&limit= */
export const listMonitoredRooms = catchAsync(async (req: Request, res: Response) => {
  const actor = req.user as any
  const { page, limit, skip } = pageParams(req.query, 20)
  const filters: Record<string, any>[] = [await monitorRoomFilter(actor)]

  const type = typeof req.query.type === 'string' ? req.query.type : ''
  if (type) {
    if (!['direct', 'group'].includes(type)) throw new AppError(httpStatus.BAD_REQUEST, 'type must be direct or group')
    filters.push({ type })
  }

  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : ''
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i')
    const matches = await User.find({ $or: [{ username: pattern }, { email: pattern }, { Id: pattern }] }).distinct('_id')
    filters.push({ $or: [{ 'participants.userId': { $in: matches } }, { name: pattern }] })
  }

  const filter = { $and: filters }
  const [rooms, total] = await Promise.all([
    Room.find(filter)
      .sort({ lastMessageAt: -1, updated_at: -1 })
      .skip(skip)
      .limit(limit)
      .populate('participants.userId', PARTICIPANT_FIELDS)
      .lean(),
    Room.countDocuments(filter),
  ])
  const counts = await messageCounts(rooms.map((room: any) => room._id))

  res.status(httpStatus.OK).json({
    success: true,
    message: 'Conversations fetched',
    data: rooms.map((room: any) => roomView(room, counts.get(String(room._id)))),
    meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
  })
})

/** GET /chat-monitor/rooms/:id/messages?page=&limit= — newest first. */
export const getMonitoredMessages = catchAsync(async (req: Request, res: Response) => {
  const actor = req.user as any
  const { id } = req.params
  if (!mongoose.Types.ObjectId.isValid(id)) throw new AppError(httpStatus.BAD_REQUEST, 'Invalid room ID')
  const { page, limit, skip } = pageParams(req.query, 50)

  const room: any = await Room.findById(id).populate('participants.userId', PARTICIPANT_FIELDS).lean()
  const participants = (room?.participants ?? []).map((participant: any) => participant.userId)
  if (!room || !participantsInScope(actor, participants.filter((user: any) => user && user._id), participants.length)) {
    throw new AppError(httpStatus.NOT_FOUND, 'Conversation not found')
  }

  const [messages, counts] = await Promise.all([
    Message.find({ roomId: room._id })
      .select('+editHistory')
      .sort({ created_at: -1 })
      .skip(skip)
      .limit(limit)
      .populate('userId', SENDER_FIELDS)
      .lean(),
    messageCounts([room._id]),
  ])
  const roomCounts = counts.get(String(room._id))
  const total = roomCounts?.total ?? 0

  const data = messages.map((message: any) => {
    const sender = message.userId && typeof message.userId === 'object' && message.userId._id ? message.userId : null
    return {
      _id: message._id,
      roomId: message.roomId,
      sender: sender
        ? { _id: sender._id, name: sender.username ?? '', role: sender.role ?? 'user', type: sender.type ?? null, image: sender.avatar?.url ?? '' }
        : null,
      senderId: sender?._id ?? message.userId ?? null,
      message: message.message ?? '',
      originalText: message.originalText ?? '',
      file: message.file ?? [],
      isEdited: Boolean(message.isEdited),
      editHistory: (message.editHistory ?? []).map((entry: any) => ({ message: entry.message ?? '', editedAt: entry.editedAt ?? null })),
      isDeleted: Boolean(message.isDeleted),
      deletedAt: message.deletedAt ?? null,
      createdAt: message.created_at ?? null,
      updatedAt: message.updated_at ?? null,
    }
  })

  res.status(httpStatus.OK).json({
    success: true,
    message: 'Conversation fetched',
    data: deliverFiles({ room: roomView(room, roomCounts), messages: data }),
    meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
  })
})
