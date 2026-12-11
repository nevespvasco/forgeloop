/**
 * Follow-ups: work a model noticed but left out of its step, written down instead of done (ADR-0084).
 *
 * The model writes a fenced block whose info string is `followups`, holding a JSON array:
 *   [{ "title": "...", "detail": "...", "reason": "..." }]
 * Everything in it is model output, so it is hostile: shapes are checked by hand, sizes are capped and control characters
 * removed. Browser-safe and free of Zod, so the engine, the mock and the renderer read a block the same way.
 */
import { fencedBlocks } from './questions'

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g
const clean = (text: string, max: number): string => text.replace(CONTROL, '').trim().slice(0, max)
const oneLine = (text: string, max: number): string => clean(text.replace(/\s+/g, ' '), max)

export const MAX_FOLLOW_UPS_PER_STEP = 10
export const MAX_FOLLOW_UPS_PER_RUN = 20
export const MAX_FOLLOW_UP_TITLE_CHARS = 120
export const MAX_FOLLOW_UP_TEXT_CHARS = 2_000
/** Raw entries read from one block before the rest is ignored. */
const MAX_RAW_ITEMS = 100

/** What to tell a model so it writes extra work down instead of doing it. Appended after rendering, never templated. */
export const FOLLOW_UPS_RULE =
  'Stay within the task of this step. When you notice other work worth doing (a bug next to the one you fixed, a missing test, a refactor that belongs in its own pull request), ' +
  'do not do it here. Write it down in one fenced code block whose info string is `followups`, holding a JSON array of at most ' +
  `${MAX_FOLLOW_UPS_PER_STEP} objects: {"title": "a short imperative title", "detail": "what to do and where", "reason": "why it is not part of this task"}. ` +
  'A person decides later whether each one becomes a run, a factory or an issue. When there is nothing to add, write no `followups` block.'

/** Two titles name the same follow-up when they match ignoring case and spacing. */
export const followUpKey = (title: string): string => title.toLowerCase().replace(/\s+/g, ' ').trim()

/** A follow-up as a run keeps it (`StepRun.followUps`): what the model proposed, plus what a person did with it. */
export interface FollowUp {
  /** Unique within the run: `fu1`, `fu2`… */
  id: string
  title: string
  detail: string
  reason?: string
  /** Set when a person dismissed it. */
  dismissedAt?: number
  /** Set when a person started a run from it: that run's id. */
  startedRunId?: string
}

/** Every follow-up a run recorded, in the order its steps reported them. */
export function followUpsOf(run: { stepRuns: readonly { followUps?: readonly FollowUp[] }[] }): FollowUp[] {
  return run.stepRuns.flatMap((s) => s.followUps ?? [])
}

/** A follow-up nobody has acted on yet. */
export const isOpenFollowUp = (f: FollowUp): boolean => f.dismissedAt === undefined && f.startedRunId === undefined

/** One follow-up as the model proposed it, after checking. */
export interface FollowUpDraft {
  title: string
  detail: string
  reason?: string
}

function checkItems(value: unknown): FollowUpDraft[] {
  const list = Array.isArray(value) ? value : []
  const result: FollowUpDraft[] = []
  const seen = new Set<string>()
  for (const raw of list.slice(0, MAX_RAW_ITEMS)) {
    if (result.length >= MAX_FOLLOW_UPS_PER_STEP) break
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const title = typeof item.title === 'string' ? oneLine(item.title, MAX_FOLLOW_UP_TITLE_CHARS) : ''
    if (!title || seen.has(followUpKey(title))) continue
    seen.add(followUpKey(title))
    const detail = typeof item.detail === 'string' ? clean(item.detail, MAX_FOLLOW_UP_TEXT_CHARS) : ''
    const reason = typeof item.reason === 'string' ? clean(item.reason, MAX_FOLLOW_UP_TEXT_CHARS) : ''
    result.push({ title, detail, ...(reason ? { reason } : {}) })
  }
  return result
}

/** The follow-ups in the last well-formed `followups` block of a model's answer. Empty when there is none. */
export function parseFollowUps(output: string): FollowUpDraft[] {
  const blocks = fencedBlocks(output, 'followups')
  for (let n = blocks.length - 1; n >= 0; n--) {
    let parsed: unknown
    try {
      parsed = JSON.parse((blocks[n] as { body: string }).body)
    } catch {
      continue
    }
    const items = checkItems(parsed)
    if (items.length > 0) return items
  }
  return []
}

/** The answer without its `followups` blocks: what later steps read, what is applied and what is published. */
export function stripFollowUps(output: string): string {
  const blocks = fencedBlocks(output, 'followups')
  if (blocks.length === 0) return output
  const drop = new Set<number>()
  for (const block of blocks) for (let i = block.start; i <= block.end; i++) drop.add(i)
  return output.split('\n').filter((_, i) => !drop.has(i)).join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** The longest run of backticks in `text`. Read by hand: no pattern, so nothing to backtrack. */
function longestBacktickRun(text: string): number {
  let longest = 0
  let run = 0
  for (const ch of text) {
    run = ch === '`' ? run + 1 : 0
    if (run > longest) longest = run
  }
  return longest
}

/**
 * One line of model text as a Markdown code span, for GitHub: inside it a mention, a `#` reference, a link or HTML is plain
 * text. The span's fence is longer than any backtick run in the text, so the text cannot close it.
 */
export function inertInline(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  if (!line) return ''
  const fence = '`'.repeat(longestBacktickRun(line) + 1)
  return fence.length === 1 ? `${fence}${line}${fence}` : `${fence} ${line} ${fence}`
}

/** Model text as a fenced code block, for GitHub: the fence is longer than any backtick run inside, so the text cannot end it. */
export function inertBlock(text: string): string {
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(text) + 1))
  return `${fence}text\n${text}\n${fence}`
}

/**
 * What a step's accepted answer adds to a run (ADR-0084): the new follow-ups with their ids, and the answer without its block.
 * Shared by the engine and the mock, so both apply the same rules. `known` is every follow-up the run already has: repeats are
 * dropped (by title, ignoring case and spacing), ids go on counting, and the run never holds more than `MAX_FOLLOW_UPS_PER_RUN`.
 * Undefined when the answer has no block that holds up (the text then stays as it is). `items` can be empty when all were repeats.
 */
export function acceptFollowUps(output: string, known: readonly FollowUp[]): { output: string; items: FollowUp[] } | undefined {
  const found = parseFollowUps(output)
  if (found.length === 0) return undefined
  const seen = new Set(known.map((f) => followUpKey(f.title)))
  let number = known.length
  const items: FollowUp[] = []
  for (const draft of found) {
    if (known.length + items.length >= MAX_FOLLOW_UPS_PER_RUN) break
    const key = followUpKey(draft.title)
    if (seen.has(key)) continue
    seen.add(key)
    items.push({ id: `fu${++number}`, ...draft })
  }
  return { output: stripFollowUps(output), items }
}

/** Why a person cannot act on a follow-up any more, or undefined when they can. Used by the run manager and the mock. */
export function followUpBlocker(followUp: FollowUp | undefined): { code: 'not-found' | 'invalid'; message: string } | undefined {
  if (!followUp) return { code: 'not-found', message: 'That follow-up is not on this run.' }
  if (followUp.startedRunId) return { code: 'invalid', message: 'A run was already started from this follow-up.' }
  if (followUp.dismissedAt) return { code: 'invalid', message: 'This follow-up was dismissed.' }
  return undefined
}

/** The step runs with one follow-up changed. Steps that do not hold it are returned as they are. */
export function patchFollowUp<T extends { followUps?: FollowUp[] }>(stepRuns: readonly T[], followUpId: string, change: Partial<FollowUp>): T[] {
  return stepRuns.map((s) => (s.followUps?.some((f) => f.id === followUpId) ? { ...s, followUps: s.followUps.map((f) => (f.id === followUpId ? { ...f, ...change } : f)) } : s))
}
