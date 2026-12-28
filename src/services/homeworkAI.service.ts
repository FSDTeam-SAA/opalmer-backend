import { openai } from '../config/openai.config'
import AppError from '../errors/AppError'

export type HomeworkDraft = { title: string; instructions: string }
export type HomeworkDraftInput = {
  prompt: string
  kind: 'assignment' | 'homework'
  subject?: string
  grade?: string | number
  lessonTitle?: string
}

const draftSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string' },
    instructions: { type: 'string' },
  },
  required: ['title', 'instructions'],
}

export const buildHomeworkPrompt = (input: HomeworkDraftInput) => {
  const label = input.kind === 'homework' ? 'homework' : 'classroom assignment'
  const context = [
    input.grade !== undefined && input.grade !== '' ? `Grade: ${input.grade}` : '',
    input.subject ? `Subject: ${input.subject}` : '',
    input.lessonTitle ? `Lesson: ${input.lessonTitle}` : '',
  ].filter(Boolean).join('\n')
  return `Write ${label} for students.
${context}

Teacher request:
"""${input.prompt}"""

Rules:
- "title" is short (at most 80 characters).
- "instructions" are clear, numbered steps a student (and a parent helping at home) can follow.
- Keep language age-appropriate. Do not mention AI.`
}

/** Strips anything outside the expected shape and enforces length limits. */
export const normalizeHomeworkDraft = (raw: unknown): HomeworkDraft => {
  let parsed: any = raw
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw) } catch {
      const match = raw.match(/\{[\s\S]*\}/)
      try { parsed = match ? JSON.parse(match[0]) : null } catch { parsed = null }
    }
  }
  const title = String(parsed?.title ?? '').trim().slice(0, 200)
  const instructions = String(parsed?.instructions ?? '').trim().slice(0, 20000)
  if (!title && !instructions) throw new AppError(502, 'The AI did not return a draft. Try a more specific prompt.')
  return { title, instructions }
}

export const generateHomeworkDraft = async (input: HomeworkDraftInput): Promise<HomeworkDraft> => {
  if (!process.env.OPENAI_API_KEY) throw new AppError(503, 'AI drafting is not configured on the server yet.')
  try {
    const completion = await openai.chat.completions.create({
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      messages: [
        { role: 'system', content: 'You help K-12 teachers write clear, accurate assignments and homework.' },
        { role: 'user', content: buildHomeworkPrompt(input) },
      ],
      temperature: 0.4,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'homework_draft', strict: true, schema: draftSchema },
      },
    })
    return normalizeHomeworkDraft(completion.choices[0]?.message?.content ?? '')
  } catch (err: any) {
    if (err instanceof AppError) throw err
    const status = Number(err?.status ?? err?.statusCode ?? err?.cause?.status)
    if (status === 429) throw new AppError(429, 'The AI service is busy or out of credits. Try again shortly.')
    if (status === 401) throw new AppError(503, 'AI drafting is not configured correctly on the server.')
    throw new AppError(502, 'The AI service could not create a draft. Try again.')
  }
}
