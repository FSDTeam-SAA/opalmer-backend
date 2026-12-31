// What chat participants may see of a message. Deleted messages stay in the
// database (text + files) for admin review, but participants only receive a
// "deleted" placeholder. Admin-only audit fields never leave the server here.
export const DELETED_PLACEHOLDER = 'Message deleted'

const plain = (value: any) =>
  value && typeof value.toObject === 'function' ? value.toObject() : { ...value }

export const toParticipantMessage = <T = any>(value: T): T => {
  if (!value || typeof value !== 'object') return value
  const message = plain(value)
  delete message.editHistory
  delete message.translations
  delete message.detectedLanguage
  if (message.isDeleted === true) {
    message.message = ''
    delete message.originalText
    message.file = []
  }
  return message
}

export const toParticipantMessages = <T = any>(values: T[]): T[] =>
  (values ?? []).map((value) => toParticipantMessage(value))

// Rooms embed their last message both as text and as a populated document.
export const toParticipantRoom = <T = any>(value: T): T => {
  if (!value || typeof value !== 'object') return value
  const room = plain(value)
  const last = room.lastMessageId
  if (last && typeof last === 'object' && 'isDeleted' in last) {
    room.lastMessageId = toParticipantMessage(last)
    if (last.isDeleted === true) room.lastMessage = DELETED_PLACEHOLDER
  }
  return room
}
