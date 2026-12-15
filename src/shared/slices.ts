/**
 * The slice ledger (ADR-0133): a large task is cut into slices, and the engine, not the model, keeps track of which slice is built.
 * Zod-free and pure, so the engine, the renderer's mock and the UI apply the same rules.
 *
 * Everything here reads model output: the slice list, the notes a pass leaves for the next. It is hostile text. It is capped, control
 * characters are removed, and it only ever becomes a template value (rendered once, never re-expanded), never a command or a path.
 */
import { stripArtifacts } from './artifacts'

/** The most slices a task is cut into (ADR-0117). */
export const MAX_SLICES = 6
/** Extra passes a slice gets when the project's checks fail after it, before the loop moves on (its failure stays on the ledger). */
export const SLICE_RETRIES = 1
/** Passes a slice loop may run beyond one per slice: a bound on all retries together, whatever the list says. */
export const SLICE_SPARE_PASSES = 3
/** Longest slice title kept, in characters. */
export const MAX_SLICE_TITLE_CHARS = 120
/** Longest slice text kept, in characters. */
export const MAX_SLICE_TEXT_CHARS = 2000
/** The notes a pass leaves for the next one: at most this many characters and lines. */
export const MAX_NOTES_CHARS = 1500
export const MAX_NOTES_LINES = 15

/** The heading a slice pass writes its notes for the next pass under. */
export const NOTES_HEADING = 'Notes for the next slice:'
/** The heading the old slice prompt asked for: kept in the notes so a loop without a ledger still knows what is done. */
export const DONE_HEADING = 'Done so far:'

export interface SliceItem {
  title: string
  /** The whole slice as the plan wrote it: what it delivers and how to tell it is done. */
  text: string
}

/** Which slices are built. Indexes are into `items`, from 0. */
export interface SliceLedger {
  items: SliceItem[]
  /** Slices that count as done, in the order they were finished. */
  done: number[]
  /** Of `done`, the slices that ran out of passes with the project's checks still failing. Verification catches those. */
  failedChecks: number[]
  /** Passes each slice has had, by index. */
  attempts: number[]
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F]/g

function clean(text: string, max: number): string {
  return text.replace(CONTROL, '').trim().slice(0, max)
}

/** A title from the first line of a slice: list markers, emphasis and a trailing colon taken off. */
function titleOf(firstLine: string): string {
  return clean(trimEndChars(firstLine.replace(/^\s*(?:\d+[.)]|[-*+])\s+/, '').replace(/\*\*|__|`/g, ''), ': \t'), MAX_SLICE_TITLE_CHARS)
}

/** The first top-level JSON array in `text`, or undefined. Brackets inside strings are ignored; never throws. */
function firstJsonArray(text: string): unknown[] | undefined {
  const start = text.indexOf('[')
  if (start < 0) return undefined
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') inString = true
    else if (c === '[') depth++
    else if (c === ']' && --depth === 0) {
      try {
        const value: unknown = JSON.parse(text.slice(start, i + 1))
        return Array.isArray(value) ? value : undefined
      } catch {
        return undefined
      }
    }
  }
  return undefined
}

function fromJson(entry: unknown): SliceItem | undefined {
  if (typeof entry === 'string') {
    const title = titleOf(entry.split('\n')[0] ?? '')
    return title ? { title, text: clean(entry, MAX_SLICE_TEXT_CHARS) } : undefined
  }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined
  const o = entry as Record<string, unknown>
  const str = (key: string): string => (typeof o[key] === 'string' ? (o[key] as string) : '')
  const title = titleOf(str('title') || str('name'))
  if (!title) return undefined
  const parts = [title, str('delivers') && `Delivers: ${str('delivers')}`, (str('doneWhen') || str('done_when') || str('done')) && `Done when: ${str('doneWhen') || str('done_when') || str('done')}`]
  return { title, text: clean(parts.filter(Boolean).join('\n'), MAX_SLICE_TEXT_CHARS) }
}

const NUMBERED = /^\s{0,3}(\d{1,2})[.)]\s+\S/

/**
 * The slices a plan step wrote: a JSON array of `{ title, delivers, doneWhen }` (or of strings), or else a numbered Markdown list where
 * every `N.` line opens a slice and the lines under it belong to it. Undefined when fewer than two slices can be read: the loop then
 * runs as it did before the ledger, so a plan in an unexpected shape never stops a task.
 */
export function parseSliceList(text: string, max = MAX_SLICES): { items: SliceItem[]; dropped: number } | undefined {
  const source = text.slice(0, 200_000)
  let items: SliceItem[] = []
  const json = firstJsonArray(source)
  if (json && json.length > 0) items = json.map(fromJson).filter((s): s is SliceItem => s !== undefined)
  if (items.length === 0) {
    const blocks: string[][] = []
    for (const line of source.split('\n')) {
      if (NUMBERED.test(line)) blocks.push([line])
      else if (blocks.length > 0) blocks[blocks.length - 1]?.push(line)
    }
    items = blocks
      .map((lines) => ({ title: titleOf(lines[0] ?? ''), text: clean(lines.join('\n').replace(/\n{3,}/g, '\n\n'), MAX_SLICE_TEXT_CHARS) }))
      .filter((s) => s.title !== '')
  }
  // The same title twice is the same slice.
  const seen = new Set<string>()
  items = items.filter((s) => (seen.has(s.title.toLowerCase()) ? false : (seen.add(s.title.toLowerCase()), true)))
  if (items.length < 2) return undefined
  const cap = Math.max(2, Math.floor(max))
  return { items: items.slice(0, cap), dropped: Math.max(0, items.length - cap) }
}

export function newLedger(items: readonly SliceItem[]): SliceLedger {
  return { items: [...items], done: [], failedChecks: [], attempts: items.map(() => 0) }
}

/** The slice the next pass builds, or undefined when every slice is done. */
export function currentSlice(ledger: SliceLedger): number | undefined {
  const index = ledger.items.findIndex((_, i) => !ledger.done.includes(i))
  return index < 0 ? undefined : index
}

export function ledgerComplete(ledger: SliceLedger): boolean {
  return currentSlice(ledger) === undefined
}

/** How many passes a slice loop may run for this ledger: one per slice and a few spare, never more than `cap`. */
export function slicePasses(ledger: SliceLedger, cap: number): number {
  return Math.max(1, Math.min(cap, ledger.items.length + SLICE_SPARE_PASSES))
}

/**
 * The ledger after a pass built slice `index`. The project's checks passed: the slice is done. They failed: the next pass builds the
 * same slice again, told to fix the checks first, unless it has had its retries. Then it counts as done with failing checks and the
 * loop moves on: a project that already failed before the task must not hold every slice back, and the verification that follows runs
 * the same checks again on the whole change.
 */
export function advanceLedger(ledger: SliceLedger, index: number, checksPassed: boolean): SliceLedger {
  if (index < 0 || index >= ledger.items.length || ledger.done.includes(index)) return ledger
  const attempts = ledger.attempts.map((n, i) => (i === index ? n + 1 : n))
  if (checksPassed) return { ...ledger, attempts, done: [...ledger.done, index] }
  if ((attempts[index] ?? 0) > SLICE_RETRIES) return { ...ledger, attempts, done: [...ledger.done, index], failedChecks: [...ledger.failedChecks, index] }
  return { ...ledger, attempts }
}

/** What a slice pass is told about the ledger: the slice to build, and the titles of the ones done and to come. */
export function sliceView(ledger: SliceLedger): { index: number; total: number; text: string; done: string; todo: string } | undefined {
  const index = currentSlice(ledger)
  if (index === undefined) return undefined
  const line = (i: number): string => {
    const failing = ledger.failedChecks.includes(i) ? ' (the project\'s checks still failed after it)' : ''
    return `${i + 1}. ${ledger.items[i]?.title ?? ''}${failing}`
  }
  const done = ledger.done.map(line)
  const todo = ledger.items.map((_, i) => i).filter((i) => i !== index && !ledger.done.includes(i)).map(line)
  return {
    index: index + 1,
    total: ledger.items.length,
    text: ledger.items[index]?.text ?? '',
    done: done.length > 0 ? done.join('\n') : '(none yet)',
    todo: todo.length > 0 ? todo.join('\n') : '(none: this is the last slice)'
  }
}

/** Whether a command step's output says it passed: only the last line, which the engine writes, counts. */
export function checksPassed(output: string): boolean {
  return /^exit code: 0$/i.test(output.trimEnd().split('\n').pop()?.trim() ?? '')
}

/** The text without any of `chars` at its end: a loop, since a `[...]+$` pattern backtracks quadratically on a long run. */
function trimEndChars(text: string, chars: string): string {
  let end = text.length
  while (end > 0 && chars.includes(text.charAt(end - 1))) end--
  return text.slice(0, end)
}

/** Whether a line is this heading: emphasis, a Markdown heading mark and the colon are allowed around it. */
function isHeading(line: string, heading: string): boolean {
  return trimEndChars(line.trim().replace(/^[#*_\s]+/, ''), '*_ \t').replace(/:$/, '').toLowerCase() === heading.replace(/:$/, '').toLowerCase()
}

/** The lines under a heading, up to the next of the known headings, a Markdown heading or the end. */
function section(lines: readonly string[], heading: string): string[] {
  const at = lines.findIndex((l) => isHeading(l, heading))
  if (at < 0) return []
  const out: string[] = []
  for (const line of lines.slice(at + 1)) {
    if (isHeading(line, NOTES_HEADING) || isHeading(line, DONE_HEADING) || /^\s*#{1,6}\s/.test(line)) break
    out.push(line)
  }
  while (out.length > 0 && out[out.length - 1]?.trim() === '') out.pop()
  return out
}

/**
 * What a slice pass leaves for the next: its "Notes for the next slice:" and "Done so far:" sections, without any proposed file (those
 * are on disk). A pass that wrote neither leaves the end of its answer, files taken out. Capped in characters and lines.
 */
export function sliceNotes(output: string): string {
  const text = stripArtifacts(output.slice(0, 400_000)).replace(CONTROL, '')
  const lines = text.split('\n')
  const notes = section(lines, NOTES_HEADING)
  const done = section(lines, DONE_HEADING)
  const picked = [...(notes.length > 0 ? [NOTES_HEADING, ...notes] : []), ...(done.length > 0 ? [DONE_HEADING, ...done] : [])]
  const body = picked.length > 0 ? picked : lines.filter((l) => l.trim() !== '').slice(-MAX_NOTES_LINES)
  const capped = body.filter((l, i, all) => !(l.trim() === '' && all[i - 1]?.trim() === '')).slice(0, MAX_NOTES_LINES * 2)
  return capped.join('\n').slice(0, MAX_NOTES_CHARS).trim()
}

/**
 * The variables an output gives a later step: `{{steps.<id>.output}}` always, `{{steps.<id>.notes}}` only when the template uses it.
 * A command's output is already shaped for prompts before it gets here (`commandOutputForPrompt`: failures and the end kept).
 */
export function stepOutputVariables(outputs: ReadonlyMap<string, string>, uses: (name: string) => boolean): Record<string, string> {
  const vars: Record<string, string> = {}
  for (const [id, text] of outputs) {
    vars[`steps.${id}.output`] = text
    if (uses(`steps.${id}.notes`)) vars[`steps.${id}.notes`] = sliceNotes(text)
  }
  return vars
}
