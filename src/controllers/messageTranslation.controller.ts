import { Request, Response } from 'express'
import httpStatus from 'http-status'
import mongoose from 'mongoose'
import AppError from '../errors/AppError'
import { Message } from '../models/message.model'
import catchAsync from '../utils/catchAsync'
import { canAccessRoom } from '../utils/chatAccess'
import {
  MAX_TRANSLATION_BATCH,
  isSupportedLanguage,
  translateTexts,
} from '../services/translation.service'

const cachedTranslation = (translations: unknown, lang: string): string | undefined => {
  if (!translations) return undefined
  if (translations instanceof Map) return translations.get(lang)
  return (translations as Record<string, string>)[lang]
}

/**
 * POST /messages/translate  { messageIds: string[] (<= 20), lang?: string }
 * Translates other people's messages into the reader's language for display.
 * Responds with { lang, items: [{ messageId, text }] } in request order.
 */
export const translateMessages = catchAsync(async (req: Request, res: Response) => {
  const authUser = req.user as any
  if (!authUser?._id) throw new AppError(httpStatus.UNAUTHORIZED, 'User not authenticated')
  const userId = String(authUser._id)

  const { messageIds, lang: requestedLang } = req.body ?? {}
  if (!Array.isArray(messageIds) || !messageIds.length) {
    throw new AppError(httpStatus.BAD_REQUEST, 'messageIds must be a non-empty array')
  }
  if (messageIds.length > MAX_TRANSLATION_BATCH) {
    throw new AppError(httpStatus.BAD_REQUEST, `Translate at most ${MAX_TRANSLATION_BATCH} messages at a time`)
  }
  if (!messageIds.every((id) => typeof id === 'string' && mongoose.Types.ObjectId.isValid(id))) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Invalid message ID')
  }
  const lang = requestedLang ?? authUser.language ?? 'en'
  if (!isSupportedLanguage(lang)) throw new AppError(httpStatus.BAD_REQUEST, 'Unsupported language')

  const ids = [...new Set(messageIds as string[])]
  const messages = await Message.find({ _id: { $in: ids } })
    .select('roomId userId message isDeleted +translations')
    .lean()

  // Every room the requested messages belong to must be one the reader is in.
  const roomIds = [...new Set(messages.map((message: any) => String(message.roomId)))]
  for (const roomId of roomIds) await canAccessRoom(userId, roomId)

  const byId = new Map(messages.map((message: any) => [String(message._id), message]))
  const wanted = ids
    .map((id) => byId.get(id))
    .filter((message: any) =>
      message &&
      !message.isDeleted &&
      String(message.userId) !== userId &&
      typeof message.message === 'string' &&
      message.message.trim(),
    ) as any[]

  const texts = new Map<string, string>()
  const missing: any[] = []
  for (const message of wanted) {
    const cached = cachedTranslation(message.translations, lang)
    if (typeof cached === 'string') texts.set(String(message._id), cached)
    else missing.push(message)
  }

  if (missing.length) {
    const translated = await translateTexts(missing.map((message) => message.message), lang)
    await Promise.all(missing.map(async (message, index) => {
      texts.set(String(message._id), translated[index])
      try {
        // Matching on the current text skips the cache if the message was edited meanwhile.
        await Message.updateOne(
          { _id: message._id, message: message.message },
          { $set: { [`translations.${lang}`]: translated[index] } },
        )
      } catch {
        // The translation is still returned; caching is best effort.
      }
    }))
  }

  res.status(httpStatus.OK).json({
    success: true,
    message: 'Messages translated',
    data: {
      lang,
      items: wanted.map((message) => ({
        messageId: String(message._id),
        text: texts.get(String(message._id))!,
      })),
    },
  })
})
