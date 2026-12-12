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
/** Conditions one question may carry, and options one condition may list. */
export const MAX_CONDITIONS = 3
/** Raw options read from one question before the rest is ignored. */
const MAX_RAW_OPTIONS = 50

/** What to tell a model so it asks in a form the app can show one question at a time. Appended after rendering, never templated. */
export const QUESTIONS_RULE =
  'When you need the person to decide something, do not guess and do not ask in prose. Put every question in one fenced code block whose info string is `questions`, ' +
  `holding a JSON array of at most ${MAX_QUESTIONS} objects: {"id": "q1", "question": "…", "options": ["…", "…"], "recommended": 0}. ` +
  `Give ${MIN_OPTIONS} to ${MAX_OPTIONS} short, distinct options. Put the option you would pick first and set "recommended" to 0: the person sees your suggestion first. The person can also write their own answer. ` +
  'Questions are shown in order. When a question only makes sense after certain answers to an EARLIER question in the same block, add ' +
  '"when": {"<earlier id>": [indexes of the options that make it relevant]} and the app skips it for any other answer; when the right options depend on that answer, ' +
  'write one variant of the question per branch, each with its own "when", instead of one question that mixes them. Never leave a question that the earlier answers make irrelevant. ' +
  'What you cannot foresee, ask in a later round. ' +
  'Ask only what you cannot read in the project context or earlier answers. When nothing is left to ask, write no `questions` block.'

/** The question applies only when the earlier question `id` was answered with one of `options` (indexes into that question's options). */
export interface QuestionCondition {
  id: string
  options: number[]
}

export interface StepQuestion {
  id: string
  question: string
  /** The suggested option is always first when there is one: `recommended` is then 0. */
  options: string[]
  /** Index into `options` of the answer the model suggests. */
  recommended?: number
  /** The question is shown only when every condition holds. Each one refers to an earlier question. */
  when?: QuestionCondition[]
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

export interface FencedBlock {
  start: number
  end: number
  body: string
}
type Block = FencedBlock

/** The fenced blocks whose info string is `questions`, with the line range each one covers (closing fence included). */
function questionBlocks(output: string): Block[] {
  return fencedBlocks(output, 'questions')
}

/** The fenced blocks whose info string is `kind` (lower case), with the line range each one covers (closing fence included). */
export function fencedBlocks(output: string, kind: string): FencedBlock[] {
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
    if (info === kind) blocks.push({ start, end, body: body.join('\n') })
  }
  return blocks
}

/** Where each option the model wrote ended up (`undefined`: dropped), so an index the model used can still be found. */
type OptionMap = (number | undefined)[]

/**
 * The conditions of one question, read from `"when": {"<earlier id>": [option indexes]}`. Model output, so hostile: a condition
 * must name a question accepted before this one (no cycles), its indexes are the model's own and are rewritten through the
 * map of the question they point to, and a condition that does not hold up is dropped, which makes the question always apply.
 */
function checkWhen(raw: unknown, earlier: ReadonlyMap<string, OptionMap>): QuestionCondition[] | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const conditions: QuestionCondition[] = []
  for (const [id, value] of Object.entries(raw)) {
    if (conditions.length >= MAX_CONDITIONS) break
    const map = earlier.get(id)
    if (!map || !Array.isArray(value)) continue
    const options: number[] = []
    for (const index of value.slice(0, MAX_RAW_OPTIONS)) {
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= map.length) continue
      const mapped = map[index]
      if (mapped !== undefined && !options.includes(mapped)) options.push(mapped)
    }
    if (options.length > 0) conditions.push({ id, options: options.sort((a, b) => a - b) })
  }
  return conditions.length > 0 ? conditions : undefined
}

function checkQuestions(value: unknown): StepQuestion[] {
  const list = Array.isArray(value) ? value : value && typeof value === 'object' && Array.isArray((value as { questions?: unknown }).questions) ? (value as { questions: unknown[] }).questions : []
  const result: StepQuestion[] = []
  const seen = new Set<string>()
  const maps = new Map<string, OptionMap>()
  for (const raw of list) {
    if (result.length >= MAX_QUESTIONS) break
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const question = typeof item.question === 'string' ? clean(item.question, MAX_QUESTION_CHARS) : ''
    if (!question) continue
    let options: string[] = []
    // Where each option the model wrote went: an option that repeats another points at it, one that is dropped has no place.
    let map: OptionMap = []
    if (Array.isArray(item.options)) {
      for (const option of item.options.slice(0, MAX_RAW_OPTIONS)) {
        const text = typeof option === 'string' ? oneLine(option, MAX_OPTION_CHARS) : ''
        if (!text) {
          map.push(undefined)
          continue
        }
        const at = options.indexOf(text)
        if (at >= 0) map.push(at)
        else if (options.length >= MAX_OPTIONS) map.push(undefined)
        else {
          options.push(text)
          map.push(options.length - 1)
        }
      }
    }
    if (options.length < MIN_OPTIONS) continue
    let id = typeof item.id === 'string' ? oneLine(item.id, 40).replace(/[^\w.-]/g, '') : ''
    if (!id || seen.has(id)) id = `q${result.length + 1}`
    while (seen.has(id)) id = `${id}_`
    seen.add(id)
    let recommended = typeof item.recommended === 'number' && Number.isInteger(item.recommended) && item.recommended >= 0 && item.recommended < map.length ? map[item.recommended] : undefined
    // The suggestion always comes first.
    if (recommended !== undefined && recommended > 0) {
      const first = recommended
      options = [options[first] as string, ...options.slice(0, first), ...options.slice(first + 1)]
      map = map.map((to) => (to === undefined ? undefined : to === first ? 0 : to < first ? to + 1 : to))
      recommended = 0
    }
    const when = checkWhen(item.when, maps)
    maps.set(id, map)
    result.push({ id, question, options, ...(recommended !== undefined ? { recommended } : {}), ...(when ? { when } : {}) })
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

/**
 * Whether a question is shown given the answers so far. Every condition must hold: the question it names was not itself
 * skipped, and it was answered with one of the listed options. Own words (`other`) and a question not answered yet count as
 * holding, because nobody can tell what they mean: when in doubt, ask.
 */
function holds(question: StepQuestion, byId: ReadonlyMap<string, QuestionAnswer>, skipped: ReadonlySet<string>): boolean {
  for (const condition of question.when ?? []) {
    if (skipped.has(condition.id)) return false
    const given = byId.get(condition.id)
    if (given === undefined || given.other !== undefined) continue
    if (given.option === undefined || !condition.options.includes(given.option)) return false
  }
  return true
}

/** The questions that apply once `answers` are known, in order. Answers to later questions never matter: a condition only looks back. */
export function applicableQuestions(questions: readonly StepQuestion[], answers: readonly QuestionAnswer[]): StepQuestion[] {
  const byId = new Map(answers.map((a) => [a.id, a] as const))
  const skipped = new Set<string>()
  const result: StepQuestion[] = []
  for (const q of questions) {
    if (holds(q, byId, skipped)) result.push(q)
    else skipped.add(q.id)
  }
  return result
}

/** Answers that pick the suggested option of every question that applies once the earlier suggestions are taken. */
export function recommendedAnswers(questions: readonly StepQuestion[]): QuestionAnswer[] {
  const byId = new Map<string, QuestionAnswer>()
  const skipped = new Set<string>()
  const answers: QuestionAnswer[] = []
  for (const q of questions) {
    if (!holds(q, byId, skipped)) {
      skipped.add(q.id)
      continue
    }
    const answer = { id: q.id, option: recommendedOption(q) }
    byId.set(q.id, answer)
    answers.push(answer)
  }
  return answers
}

/**
 * What to send for the questions of a round, given the person's picks so far: a question not picked yet takes its suggestion,
 * and only the questions that apply are kept. Used by the screen, so what is sent is what the person was shown.
 */
export function completeAnswers(questions: readonly StepQuestion[], picks: readonly QuestionAnswer[]): QuestionAnswer[] {
  const byId = new Map(picks.map((p) => [p.id, p] as const))
  const filled = questions.map((q) => byId.get(q.id) ?? { id: q.id, option: recommendedOption(q) })
  const applicable = new Set(applicableQuestions(questions, filled).map((q) => q.id))
  return filled.filter((a) => applicable.has(a.id))
}

/** The index in `questions` of the nearest question that applies after (`step` 1) or before (`step` -1) `from`, or -1 when there is none. */
export function nextQuestionIndex(questions: readonly StepQuestion[], picks: readonly QuestionAnswer[], from: number, step: 1 | -1 = 1): number {
  const applicable = new Set(completeAnswers(questions, picks).map((a) => a.id))
  for (let i = from + step; i >= 0 && i < questions.length; i += step) if (applicable.has((questions[i] as StepQuestion).id)) return i
  return -1
}

/**
 * Checks answers against the questions that were asked and turns them into what the audit trail keeps.
 * Returns an error text when an answer does not fit: an unknown or repeated id, an answer to a question that does not apply, a missing answer,
 * an option out of range, an empty "other". The text of each answer comes from the stored questions, never from what the caller sent for an option.
 */
export function resolveAnswers(questions: readonly StepQuestion[], answers: readonly QuestionAnswer[]): { ok: true; answered: AnsweredQuestion[] } | { ok: false; error: string } {
  const byId = new Map<string, QuestionAnswer>()
  for (const answer of answers) {
    if (!questions.some((q) => q.id === answer.id)) return { ok: false, error: 'An answer is for a question that was not asked.' }
    if (byId.has(answer.id)) return { ok: false, error: 'A question was answered twice.' }
    byId.set(answer.id, answer)
  }
  const applicable = new Set(applicableQuestions(questions, answers).map((q) => q.id))
  for (const id of byId.keys()) if (!applicable.has(id)) return { ok: false, error: 'An answer is for a question that does not apply.' }
  const answered: AnsweredQuestion[] = []
  for (const q of questions) {
    if (!applicable.has(q.id)) continue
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

/**
 * The answers a person sent back, checked without Zod (the run manager also runs in the UI preview): the same limits as the
 * `QuestionAnswersSchema` in `domain.ts`, which stays the contract for the bridge. Unknown keys are dropped; anything else wrong is `undefined`.
 */
export function parseQuestionAnswers(value: unknown): QuestionAnswer[] | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_QUESTIONS) return undefined
  const out: QuestionAnswer[] = []
  for (const item of value as unknown[]) {
    if (typeof item !== 'object' || item === null) return undefined
    const { id, option, other } = item as { id?: unknown; option?: unknown; other?: unknown }
    if (typeof id !== 'string' || id.length < 1 || id.length > 60) return undefined
    if (option !== undefined && !(typeof option === 'number' && Number.isInteger(option) && option >= 0 && option < MAX_OPTIONS)) return undefined
    if (other !== undefined && !(typeof other === 'string' && other.length <= MAX_OTHER_CHARS)) return undefined
    out.push({ id, ...(option !== undefined ? { option } : {}), ...(other !== undefined ? { other } : {}) })
  }
  return out
}
