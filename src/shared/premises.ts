/**
 * The premises a task rests on, as the readers found them (ADR-0139). A reader ends its answer with a fenced block named
 * `premises` listing what the task takes for granted that it could not find in the project (a page, a feature, a task it depends
 * on). The text is model output and therefore hostile: it is read with the fence reader, capped, cleaned of control characters
 * and never put in a command or a template. It only ever reaches a person, in the pull request.
 * Browser-safe, pure and linear.
 */
import { scanFences } from './fences'

export const PREMISES_BLOCK = 'premises'
const MAX_LINES = 6
const MAX_LINE = 200

export interface Premises {
  /** What the task assumes and the project does not confirm. */
  missing: string[]
  /** What the task says in a way that could mean more than one thing in this project. */
  ambiguous: string[]
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]+/g

const lines = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [])
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LINE))
    .filter(Boolean)
    .slice(0, MAX_LINES)

/** The premises in one answer: the last block named `premises`, or nothing when it is missing or unreadable (never an error). */
export function parsePremises(output: string): Premises {
  const block = [...scanFences(output, { maxChars: 40_000 })].reverse().find((b) => b.info.toLowerCase().split(/\s+/)[0] === PREMISES_BLOCK && b.closed)
  if (!block) return { missing: [], ambiguous: [] }
  try {
    const data: unknown = JSON.parse(block.body)
    const object = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {}
    return { missing: lines(object.missing), ambiguous: lines(object.ambiguous) }
  } catch {
    return { missing: [], ambiguous: [] }
  }
}

/** Several readers' answers together, once each line, at most eight. */
export function mergePremises(answers: readonly string[]): Premises {
  const out: Premises = { missing: [], ambiguous: [] }
  for (const answer of answers) {
    const p = parsePremises(answer)
    for (const key of ['missing', 'ambiguous'] as const)
      for (const line of p[key]) if (!out[key].some((l) => l.toLowerCase() === line.toLowerCase()) && out[key].length < 8) out[key].push(line)
  }
  return out
}

/** The marker the task factory's description carries before the notes the app wrote itself (what the task depends on). */
export const BEFORE_START_MARKER = 'Before the start: '

/** The notes the app wrote into a task factory's description, one per line. Read back from the stored run. */
export function beforeStartNotes(description: string): string[] {
  return description
    .split('\n')
    .filter((l) => l.startsWith(BEFORE_START_MARKER))
    .map((l) => l.slice(BEFORE_START_MARKER.length).replace(CONTROL, ' ').trim().slice(0, 300))
    .filter(Boolean)
    .slice(0, 5)
}
