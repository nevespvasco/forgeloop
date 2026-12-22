/**
 * What a task says it depends on, and what the scheduler does about it (ADR-0139).
 *
 * A ticket may say "Depende de: [[MR-002 …]]". Before this, nothing read that line: a task whose dependency was not done was built
 * on a base that lacked it, and the agent guessed where the work belonged. Now the scheduler finds each named note in the same
 * source, reads its state, and either lets the task go (with the fact written down), makes it wait for the dependency, which the
 * app then runs first, or asks the person (only when the note cannot be found or cannot go ahead by itself).
 *
 * Pure and linear. The task text is hostile: it is only matched here, and a name that leaves is cleaned, capped and never a path.
 */

const MAX_SCAN = 20_000
const MAX_DEPENDENCIES = 5
const MAX_NAME = 150

/** The label that says the person already decided: the task goes ahead without looking at what it depends on. Only compared. */
export const DEPENDENCY_CONFIRMED_LABEL = 'autopilot:dependency-confirmed'

/** The words that say a line names what the task needs first (Portuguese and English). */
const DEPENDS_WORDS = /^(?:depende\s+de|depends\s+on|blocked\s+by|bloquead[oa]\s+por|requer|requires?)\b/i
/** What may stand before those words: list marks, quote marks, emphasis and spaces. */
const LINE_MARKS = ' \t>*_-#'
/** What "requires" names is often not a task (`SHA-256`, `UTF-8`): after these words a bare key counts only when nothing else follows. */
const REQUIRES_WORDS = /^(?:requer|requires?)$/i
const ONLY_KEYS = /^[\s:*_.,;&+]*(?:[A-Z][A-Z0-9]{1,9}-\d{1,7}(?:[\s*_.,;&+]|\band\b|\be\b)*)+$/
/** A list line under a heading such as `## Blocked by`. */
const LIST_LINE = /^\s{0,8}(?:>\s*)?(?:[-*+]|\d{1,3}[.)])\s+/

/** What follows the "depends on" words a line starts with, or undefined when it does not start with them. Linear in the line. */
function afterDependsWords(line: string): { words: string; rest: string } | undefined {
  let start = 0
  while (start < line.length && LINE_MARKS.includes(line.charAt(start))) start++
  const rest = line.slice(start)
  const hit = DEPENDS_WORDS.exec(rest)
  return hit ? { words: hit[0], rest: rest.slice(hit[0].length) } : undefined
}
const WIKILINK = /\[\[([^\]\n]{1,300})\]\]/g
/** An issue key as trackers write it (`ENG-12`), on a line that names what the task needs first. */
const ISSUE_KEY = /\b[A-Z][A-Z0-9]{1,9}-\d{1,7}\b/g

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g

/** The note a link names, without alias, heading or block: `MR-002|Explorar` and `MR-002#Goal` both mean `MR-002`. */
export function linkName(raw: string): string | undefined {
  const name = (raw.split('|')[0] ?? '').split('#')[0]?.split('^')[0]?.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim() ?? ''
  // A name is a title, never a path: a separator or a leading dot would point outside the folder or at a hidden file.
  if (!name || name.length > MAX_NAME || /[\\/]/.test(name) || name.startsWith('.')) return undefined
  return name
}

/** The notes the task text says it depends on, in order, at most five, once each. */
export function parseDependencies(text: string, labels: readonly string[] = []): string[] {
  if (labels.some((l) => l.trim().toLowerCase() === DEPENDENCY_CONFIRMED_LABEL)) return []
  const names: string[] = []
  const add = (raw: string, keys: boolean): void => {
    const found = [...[...raw.matchAll(WIKILINK)].map((m) => linkName(m[1] ?? '')), ...(keys ? [...raw.replace(WIKILINK, ' ').matchAll(ISSUE_KEY)].map((m) => m[0]) : [])]
    for (const name of found) if (name && names.length < MAX_DEPENDENCIES && !names.some((n) => n.toLowerCase() === name.toLowerCase())) names.push(name)
  }
  // Set while the lines read are the list under a "depends on" line that named nothing itself.
  let list: { keys: boolean } | undefined
  for (const full of text.slice(0, MAX_SCAN).split('\n')) {
    const line = full.slice(0, 1000)
    const hit = afterDependsWords(line)
    if (hit) {
      const requires = REQUIRES_WORDS.test(hit.words)
      const bare = hit.rest.replace(/[\s:*_.]/g, '') === ''
      list = bare ? { keys: true } : undefined
      if (!bare) add(hit.rest, !requires || ONLY_KEYS.test(hit.rest.replace(WIKILINK, ' ')))
    } else if (list && line.trim() !== '') {
      const item = LIST_LINE.exec(line)
      if (item) add(line.slice(item[0].length), list.keys)
      else list = undefined
    }
    if (names.length >= MAX_DEPENDENCIES) break
  }
  return names
}

/** The names written in the text and the ones the tracker itself records (relations), once each, at most five. */
export function mergeDependencyNames(...lists: readonly (readonly string[])[]): string[] {
  const out: string[] = []
  for (const name of lists.flat()) if (name && !out.some((n) => n.toLowerCase() === name.toLowerCase())) out.push(name)
  return out.slice(0, MAX_DEPENDENCIES)
}

/** What the scheduler learned about one dependency. */
export interface DependencyLookup {
  name: string
  /** The note exists in the task's source. */
  found: boolean
  /** The dependency's task id, when found. */
  id?: string
  /** Its state as the source says it now ("ready", "in-review"…), empty when unknown. */
  state: string
  /** The state is one of the project's ready states: the app can run it. */
  ready: boolean
  /** The dependency is among the ready tasks this evaluation looks at, so the app will run it first. */
  inQueue: boolean
  /** The app's own record of it, when it has one. */
  phase?: string
  /** The states the project's map calls finished (merged, promoted), to tell "finished" from "someone has it". */
  doneStates?: readonly string[]
}

export type DependencyVerdict =
  | { kind: 'go'; notes: string[] }
  | { kind: 'wait'; on: string[]; reason: string }
  | { kind: 'ask'; question: string }

const clean = (text: string, max = 80): string => text.replace(CONTROL, ' ').replace(/["\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)

/**
 * The decision for one task. The order matters: a dependency that cannot be found or is stuck is a question; one that is going on or
 * waiting for its turn is a wait (the app runs it first); anything else lets the task go and is written into the pull request.
 */
export function judgeDependencies(lookups: readonly DependencyLookup[]): DependencyVerdict {
  const notes: string[] = []
  const waiting: string[] = []
  for (const dep of lookups) {
    const name = clean(dep.name)
    if (!dep.found) return { kind: 'ask', question: dependencyQuestion(`the note "${name}" that this task depends on was not found next to the tasks`) }
    if (dep.phase === 'blocked' || dep.phase === 'paused') return { kind: 'ask', question: dependencyQuestion(`"${name}", which this task depends on, is blocked`) }
    if (dep.phase === 'working' || dep.phase === 'waiting-checks') {
      waiting.push(name)
      continue
    }
    if (dep.ready) {
      if (!dep.inQueue) return { kind: 'ask', question: dependencyQuestion(`"${name}", which this task depends on, is ready but is not in this project's queue (it may belong to someone else)`) }
      waiting.push(name)
      continue
    }
    const state = clean(dep.state, 40)
    if (!(dep.doneStates ?? []).some((d) => d.trim().toLowerCase() === state.toLowerCase()))
      notes.push(`Depends on "${name}", which was "${state || 'in an unknown state'}" at the start: its changes may not be in the base branch yet.`)
  }
  if (waiting.length > 0) return { kind: 'wait', on: waiting, reason: `Waiting for ${waiting.map((n) => `"${n}"`).join(', ')} to be done first.` }
  return { kind: 'go', notes }
}

/** What the blocked task says to the person. Fixed wording around names shown quoted, capped and cleaned. */
export function dependencyQuestion(problem: string): string {
  return `Needs your answer: ${problem}. Forgeloop will not build this task on a base that lacks it. Fix the link or the state of that task, or add the label ${DEPENDENCY_CONFIRMED_LABEL} to go ahead without it, then press Resume.`
}

/** Two tasks that wait for each other never start: the loop is a question, not a silent wait. `deps` maps a task id to the ids it waits for. */
export function waitsInLoop(start: string, deps: ReadonlyMap<string, readonly string[]>): boolean {
  const seen = new Set<string>()
  const stack = [...(deps.get(start) ?? [])]
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (next === start) return true
    if (seen.has(next)) continue
    seen.add(next)
    stack.push(...(deps.get(next) ?? []))
  }
  return false
}
