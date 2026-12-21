import AppError from '../errors/AppError';
import { normalizeAnswer } from './scoring.service';

export type ScanQuestion = { index: number; question: string; options: string[] };
export type ScanReading = { readable: boolean; answers: { index: number; answer: string }[] };
/** Reads the student's chosen option per question from an answer-sheet photo. */
export type ScanReader = (input: { imageUrl: string; questions: ScanQuestion[] }) => Promise<ScanReading>;

export const visionModel = () => process.env.OPENAI_VISION_MODEL?.trim() || 'gpt-4o';

const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export const buildScanPrompt = (questions: ScanQuestion[]) => [
  'You are reading a photo of a student\'s paper answer sheet for a multiple-choice assessment.',
  'For every question below, report the option the student marked (circled, ticked, filled or written).',
  'Answer with the option letter (A, B, C, ...) as listed below. Use "" when the question is blank, has several marks, or you cannot read it confidently. Never guess.',
  'If the photo is not an answer sheet or is too blurry/dark to read, set "readable" to false.',
  'Reply with JSON only, exactly: {"readable": true|false, "answers": [{"index": <question index>, "answer": "<letter or empty>"}]} with one entry per question index.',
  '',
  ...questions.map(q => `${q.index}. ${q.question}\n${q.options.map((option, i) => `   ${letters[i]}) ${option}`).join('\n')}`),
].join('\n');

export const parseScanReply = (raw: unknown): ScanReading => {
  let parsed: any;
  try {
    const text = String(raw ?? '');
    parsed = JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? text);
  } catch { return { readable: false, answers: [] }; }
  const answers = Array.isArray(parsed?.answers) ? parsed.answers : [];
  return {
    readable: parsed?.readable !== false,
    answers: answers
      .filter((a: any) => Number.isInteger(Number(a?.index)))
      .map((a: any) => ({ index: Number(a.index), answer: String(a.answer ?? a.choice ?? '').trim() })),
  };
};

/** Maps the model's letter/text reply onto one of the question's real options ('' if none). */
export const resolveOption = (answer: string, options: string[]): string => {
  const value = normalizeAnswer(answer);
  if (!value) return '';
  const letter = value.replace(/^\(?([A-Za-z])[).:]?$/, '$1');
  if (letter.length === 1 && /[A-Za-z]/.test(letter)) {
    const index = letters.indexOf(letter.toUpperCase());
    if (index >= 0 && index < options.length) return options[index];
  }
  const exact = options.find(option => normalizeAnswer(option) === value);
  if (exact) return exact;
  const loose = options.find(option => normalizeAnswer(option).toLowerCase() === value.toLowerCase());
  return loose ?? '';
};

export const openAiScanReader: ScanReader = async ({ imageUrl, questions }) => {
  if (!process.env.OPENAI_API_KEY) throw new AppError(503, 'Scan grading is not configured on the server');
  // Loaded lazily so tests and servers without scan grading never build the client.
  const { openai } = await import('../config/openai.config');
  const completion = await openai.chat.completions.create({
    model: visionModel(),
    temperature: 0,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: 'You transcribe marked answers from photos of paper answer sheets. You output strict JSON only.' },
      { role: 'user', content: [
        { type: 'text', text: buildScanPrompt(questions) },
        { type: 'image_url', image_url: { url: imageUrl, detail: 'high' } },
      ] },
    ],
  });
  return parseScanReply(completion.choices[0]?.message?.content);
};

let reader: ScanReader = openAiScanReader;
export const readAnswerSheet: ScanReader = input => reader(input);
/** Test hook: replace the OpenAI call. Pass nothing to restore the real reader. */
export const setScanReader = (custom?: ScanReader) => { reader = custom ?? openAiScanReader; };
