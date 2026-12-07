/**
 * Questions a model asks the person during a step, with suggested answers (ADR-0061).
 *
 * The model writes a fenced block whose info string is `questions`, holding a JSON array:
 *   [{ "id": "q1", "question": "...", "options": ["...", "..."], "recommended": 0 }]
 * Everything in it is model output, so it is hostile: shapes are checked by hand, sizes are capped and control characters
 * removed. Browser-safe and free of Zod, so the engine and the renderer read a block the same way.
 */

export const MAX_QUESTIONS = 10
export const MAX_QUESTION_CHARS = 1_000
export const MIN_OPTIONS = 2
export const MAX_OPTIONS = 6
export const MAX_OPTION_CHARS = 300
export const MAX_OTHER_CHARS = 2_000
/** Rounds of questions one step may go through before it moves on with what it has. */
export const MAX_QUESTION_ROUNDS = 10

/** What to tell a model so it asks in a form the app can show one question at a time. Appended after rendering, never templated. */
export const QUESTIONS_RULE =
  'When you need the person to decide something, do not guess and do not ask in prose. Put every question in one fenced code block whose info string is `questions`, ' +
  `holding a JSON array of at most ${MAX_QUESTIONS} objects: {"id": "q1", "question": "…", "options": ["…", "…"], "recommended": 0}. ` +
  `Give ${MIN_OPTIONS} to ${MAX_OPTIONS} short, distinct options and set "recommended" to the index of the one you would pick. The person can also write their own answer. ` +
  'Ask only what you cannot read in the project context or earlier answers. When nothing is left to ask, write no `questions` block.'

export interface StepQuestion {
  id: string
  question: string
  options: string[]
  /** Index into `options` of the answer the model suggests. */
  recommended?: number
}

/** What the person chose for one question: an option, or their own words. */
export interface QuestionAnswer {
  id: string
  option?: number
  other?: string
}

/** One answer as it is kept in the audit trail. */
export interface AnsweredQuestion {
  question: string
  answer: string
  recommended: boolean
  other: boolean
}


/** A line that opens a fenced block: three or more backticks or tildes, then the info string. Read by hand: a pattern
 *  for it has a repeated fence next to a catch-all info string, which backtracks. */
function openFence(line: string): { fence: string; info: string } | undefined {
  const text = line.trimStart()
  const mark = text[0]
  if (mark !== '`' && mark !== '~') return undefined
  let n = 0
  while (text[n] === mark) n++
  if (n < 3) return undefined
  return { fence: text.slice(0, n), info: text.slice(n).trim().toLowerCase() }
}
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g

const clean = (text: string, max: number): string => text.replace(CONTROL, '').trim().slice(0, max)
const oneLine = (text: string, max: number): string => clean(text.replace(/\s+/g, ' '), max)

interface Block {
  start: number
  end: number
  body: string
}

/** The fenced blocks whose info string is `questions`, with the line range each one covers (closing fence included). */
function questionBlocks(output: string): Block[] {
  const lines = output.split('\n')
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const open = openFence(lines[i] as string)
    if (!open) {
      i++
      continue
    }
    const { fence, info } = open
    const start = i
    const body: string[] = []
    i++
    while (i < lines.length) {
      const trimmed = (lines[i] as string).trim()
      if (trimmed.startsWith(fence[0] as string) && /^(`+|~+)$/.test(trimmed) && trimmed.length >= fence.length) break
      body.push(lines[i] as string)
      i++
    }
    const end = Math.min(i, lines.length - 1)
    i++
    if (info === 'questions') blocks.push({ start, end, body: body.join('\n') })
  }
  return blocks
}

function checkQuestions(value: unknown): StepQuestion[] {
  const list = Array.isArray(value) ? value : value && typeof value === 'object' && Array.isArray((value as { questions?: unknown }).questions) ? (value as { questions: unknown[] }).questions : []
  const result: StepQuestion[] = []
  const seen = new Set<string>()
  for (const raw of list) {
    if (result.length >= MAX_QUESTIONS) break
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const question = typeof item.question === 'string' ? clean(item.question, MAX_QUESTION_CHARS) : ''
    if (!question) continue
    const options: string[] = []
    if (Array.isArray(item.options)) {
      for (const option of item.options) {
        if (options.length >= MAX_OPTIONS) break
        if (typeof option !== 'string') continue
        const text = oneLine(option, MAX_OPTION_CHARS)
        if (text && !options.includes(text)) options.push(text)
      }
    }
    if (options.length < MIN_OPTIONS) continue
    let id = typeof item.id === 'string' ? oneLine(item.id, 40).replace(/[^\w.-]/g, '') : ''
    if (!id || seen.has(id)) id = `q${result.length + 1}`
    while (seen.has(id)) id = `${id}_`
    seen.add(id)
    const recommended = typeof item.recommended === 'number' && Number.isInteger(item.recommended) && item.recommended >= 0 && item.recommended < options.length ? item.recommended : undefined
    result.push({ id, question, options, ...(recommended !== undefined ? { recommended } : {}) })
  }
  return result
}

/** The questions in the last well-formed `questions` block of a model's answer. Empty when there is none. */
export function parseQuestions(output: string): StepQuestion[] {
  const blocks = questionBlocks(output)
  for (let n = blocks.length - 1; n >= 0; n--) {
    let parsed: unknown
    try {
      parsed = JSON.parse((blocks[n] as Block).body)
    } catch {
      continue
    }
    const questions = checkQuestions(parsed)
    if (questions.length > 0) return questions
  }
  return []
}

/** The answer text without its `questions` blocks, e.g. the "Settled so far" part. */
export function stripQuestions(output: string): string {
  const blocks = questionBlocks(output)
  if (blocks.length === 0) return output
  const lines = output.split('\n')
  const drop = new Set<number>()
  for (const block of blocks) for (let i = block.start; i <= block.end; i++) drop.add(i)
  return lines.filter((_, i) => !drop.has(i)).join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** The option index used when nobody answers: the model's suggestion, else the first option. */
export const recommendedOption = (question: StepQuestion): number => question.recommended ?? 0

/** Answers that pick the suggested option of every question. */
export const recommendedAnswers = (questions: readonly StepQuestion[]): QuestionAnswer[] =>
  questions.map((q) => ({ id: q.id, option: recommendedOption(q) }))

/**
 * Checks answers against the questions that were asked and turns them into what the audit trail keeps.
 * Returns an error text when an answer does not fit: an unknown or repeated id, a missing answer, an option out of range, an empty "other".
 * The text of each answer comes from the stored questions, never from what the caller sent for an option.
 */
export function resolveAnswers(questions: readonly StepQuestion[], answers: readonly QuestionAnswer[]): { ok: true; answered: AnsweredQuestion[] } | { ok: false; error: string } {
  const byId = new Map<string, QuestionAnswer>()
  for (const answer of answers) {
    if (!questions.some((q) => q.id === answer.id)) return { ok: false, error: 'An answer is for a question that was not asked.' }
    if (byId.has(answer.id)) return { ok: false, error: 'A question was answered twice.' }
    byId.set(answer.id, answer)
  }
  const answered: AnsweredQuestion[] = []
  for (const q of questions) {
    const given = byId.get(q.id)
    if (!given) return { ok: false, error: 'Every question needs an answer.' }
    if (given.other !== undefined) {
      const text = clean(given.other, MAX_OTHER_CHARS)
      if (!text) return { ok: false, error: 'An answer in your own words cannot be empty.' }
      answered.push({ question: q.question, answer: text, recommended: false, other: true })
      continue
    }
    const option = given.option
    if (typeof option !== 'number' || !Number.isInteger(option) || option < 0 || option >= q.options.length) return { ok: false, error: 'An answer picks an option that does not exist.' }
    answered.push({ question: q.question, answer: q.options[option] as string, recommended: q.recommended === option, other: false })
  }
  return { ok: true, answered }
}

/** The text handed back to the model as the person's answers: one numbered pair per question. */
export function formatAnswers(answered: readonly AnsweredQuestion[]): string {
  return answered.map((a, i) => `${i + 1}. ${a.question}\n   Answer: ${a.answer}${a.other ? ' (the person’s own words)' : a.recommended ? ' (your recommendation)' : ''}`).join('\n')
}
