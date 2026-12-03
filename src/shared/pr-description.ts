/**
 * The AI-written part of a pull request description.
 *
 * Forgeloop only ever edits the region between two HTML comment markers; everything else in the description is the
 * author's and is preserved byte for byte. The markers also carry the head commit the text was written for, so a
 * description that fell behind can be recognised from the PR alone (the local watch list stores the same SHA).
 *
 *     <!-- forgeloop:begin sha=0123…40 -->
 *     …generated text…
 *     <!-- forgeloop:end -->
 *
 * Markers count only on a line of their own and outside fenced code blocks, so a human quoting them in a code sample
 * does not confuse the parser. If the markers are damaged (duplicated, unpaired, out of order) nothing is edited
 * automatically: `applyAiSection` throws and the user fixes the description by hand.
 *
 * Descriptions written before the app was renamed use `ai-factory:` markers. They are recognised the same way (a start
 * and an end with the same name), and rewriting such a section writes the current markers (ADR-0026).
 */

/** The marker name written today. */
export const AI_MARKER = 'forgeloop'
/** The marker name used up to 0.3.x, when the app was called AI Factory. Read, never written. */
export const LEGACY_AI_MARKER = 'ai-factory'

export const AI_BEGIN = `<!-- ${AI_MARKER}:begin`
export const AI_END = `<!-- ${AI_MARKER}:end -->`

const MARKER_NAME = `(${AI_MARKER}|${LEGACY_AI_MARKER})`
const BEGIN_LINE = new RegExp(`^[ \\t]*<!-- ${MARKER_NAME}:begin(?: sha=([0-9a-f]{40}|[0-9a-f]{64}))? -->[ \\t]*$`)
const END_LINE = new RegExp(`^[ \\t]*<!-- ${MARKER_NAME}:end -->[ \\t]*$`)
/** Anything that could open a marker of either name, in generated text. */
const MARKER_OPENER = new RegExp(`<!--\\s*${MARKER_NAME}:`, 'gi')
const FENCE = /^ {0,3}(`{3,}|~{3,})/

export type AiSectionParse =
  | { kind: 'none' }
  | {
      kind: 'ok'
      /** Offsets of the whole region, markers included (`end` is exclusive). */
      start: number
      end: number
      /** The text between the markers, without the surrounding line breaks. */
      inner: string
      sha?: string
    }
  | { kind: 'malformed'; reason: string }

interface Line {
  text: string
  /** Offset of the first character of the line. */
  at: number
  /** Offset just past the line's text (before its line break). */
  textEnd: number
}

function splitLines(body: string): Line[] {
  const lines: Line[] = []
  let at = 0
  while (at <= body.length) {
    const nl = body.indexOf('\n', at)
    const rawEnd = nl === -1 ? body.length : nl
    const textEnd = rawEnd > at && body[rawEnd - 1] === '\r' ? rawEnd - 1 : rawEnd
    lines.push({ text: body.slice(at, textEnd), at, textEnd })
    if (nl === -1) break
    at = nl + 1
  }
  return lines
}

/** Walks the lines once, tracking fenced code blocks. Calls `visit` for every line that is outside a fence. */
function scan(lines: Line[], visit: (line: Line, index: number) => void): { openFence: string | null } {
  const state: { fence: { char: string; length: number } | null } = { fence: null }
  lines.forEach((line, index) => {
    const m = FENCE.exec(line.text)
    if (state.fence) {
      const close = m?.[1]
      if (close && close[0] === state.fence.char && close.length >= state.fence.length && line.text.trim() === close) state.fence = null
      return
    }
    if (m) {
      const run = m[1] as string
      // A backtick fence's info string cannot contain a backtick; otherwise it is inline code, not a fence.
      if (!(run[0] === '`' && line.text.slice(m[0].length).includes('`'))) {
        state.fence = { char: run[0] as string, length: run.length }
        return
      }
    }
    visit(line, index)
  })
  return { openFence: state.fence ? state.fence.char.repeat(state.fence.length) : null }
}

export function parseAiSection(body: string): AiSectionParse {
  const lines = splitLines(body)
  const begins: number[] = []
  const ends: number[] = []
  const { openFence } = scan(lines, (line, i) => {
    if (BEGIN_LINE.test(line.text)) begins.push(i)
    else if (END_LINE.test(line.text)) ends.push(i)
  })
  if (begins.length === 0 && ends.length === 0) return { kind: 'none' }
  if (begins.length !== 1 || ends.length !== 1)
    return { kind: 'malformed', reason: `The description has ${begins.length} Forgeloop start marker(s) and ${ends.length} end marker(s); there must be exactly one of each.` }
  const b = begins[0] as number
  const e = ends[0] as number
  if (e < b) return { kind: 'malformed', reason: 'The Forgeloop end marker comes before its start marker.' }
  if (openFence) return { kind: 'malformed', reason: 'A code block in the description is not closed, so the Forgeloop markers cannot be located safely.' }
  const beginLine = lines[b] as Line
  const endLine = lines[e] as Line
  const begin = BEGIN_LINE.exec(beginLine.text)
  if (begin?.[1] !== END_LINE.exec(endLine.text)?.[1])
    return { kind: 'malformed', reason: 'The start and end markers of the Forgeloop section do not match (one uses the old ai-factory name).' }
  const sha = begin?.[2]
  const innerStart = Math.min(body.length, lines[b + 1]?.at ?? beginLine.textEnd)
  const inner = e === b + 1 ? '' : body.slice(innerStart, endLine.at).replace(/\r?\n$/, '')
  return { kind: 'ok', start: beginLine.at, end: endLine.textEnd, inner, ...(sha ? { sha } : {}) }
}

/** Make generated text safe to place between the markers: it can neither forge a marker nor leave a code block open. */
export function sanitizeAiContent(content: string): string {
  let text = content.replace(/\r\n/g, '\n').replace(MARKER_OPENER, (_m, name: string) => `&lt;!-- ${name}:`).trim()
  const { openFence } = scan(splitLines(text), () => undefined)
  if (openFence) text += `\n${openFence}`
  return text
}

const eolOf = (body: string): string => (body.includes('\r\n') ? '\r\n' : '\n')

/** The marked block as it will be written, with the line ending the description already uses. */
export function renderAiSection(content: string, headSha: string, eol = '\n'): string {
  const inner = sanitizeAiContent(content).replace(/\n/g, eol)
  return [`${AI_BEGIN} sha=${headSha} -->`, inner, AI_END].join(eol)
}

export interface AppliedDescription {
  body: string
  mode: 'replaced' | 'appended'
}

/**
 * Write `content` into the AI section of `body`, creating it at the end when the description has none.
 * Throws `Error` (message safe to show) when the existing markers are damaged.
 */
export function applyAiSection(body: string, content: string, headSha: string): AppliedDescription {
  const parsed = parseAiSection(body)
  if (parsed.kind === 'malformed') throw new Error(parsed.reason)
  const block = renderAiSection(content, headSha, eolOf(body))
  if (parsed.kind === 'ok') return { body: body.slice(0, parsed.start) + block + body.slice(parsed.end), mode: 'replaced' }
  if (body.trim() === '') return { body: block, mode: 'appended' }
  const eol = eolOf(body)
  const lead = body.endsWith(`${eol}${eol}`) ? '' : body.endsWith(eol) ? eol : eol + eol
  return { body: body + lead + block, mode: 'appended' }
}

/** The description without its AI section: what the human wrote. `applyAiSection` never changes this. */
export function humanText(body: string): string {
  const parsed = parseAiSection(body)
  return parsed.kind === 'ok' ? body.slice(0, parsed.start) + body.slice(parsed.end) : body
}

/** The commit the AI text was written for, or undefined when there is no section or it predates the marker's `sha`. */
export function aiSectionSha(body: string): string | undefined {
  const parsed = parseAiSection(body)
  return parsed.kind === 'ok' ? parsed.sha : undefined
}

/**
 * A description is stale when new commits landed after its AI section was written. A PR with no AI section is not
 * stale (there is nothing to be out of date); an unknown SHA is treated as stale, since it cannot be shown to be current.
 */
export function isDescriptionStale(body: string, headSha: string, storedSha?: string): boolean {
  const parsed = parseAiSection(body)
  if (parsed.kind !== 'ok') return false
  const written = parsed.sha ?? storedSha
  return written !== headSha
}
