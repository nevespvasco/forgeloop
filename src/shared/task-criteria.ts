import { lastFencedBlock } from './verification'

/**
 * The acceptance criteria of a task, read by code and not by a model (ADR-0161): the list under a heading such as "Critérios de aceitação"
 * or "Acceptance criteria". The task text is hostile: items are capped, control characters removed, and they are only ever compared and
 * shown, never used as a command or a template.
 */

const MAX_CRITERIA = 20
const MAX_CHARS = 240
const MAX_SCAN = 200_000

const HEADING = /^\s*(?:#{1,6}\s*|\*\*|__)?\s*(?:crit[eé]rios?\s+de\s+aceita[cç][aã]o|acceptance\s+criteria|definition\s+of\s+done|done\s+when|aceita[cç][aã]o)\s*(?:\*\*|__)?\s*:?\s*(?:\*\*|__)?\s*$/i
const ANY_HEADING = /^\s*#{1,6}\s+\S/
const ITEM = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/

const clean = (text: string): string => text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS)

/** The criteria in the order they are written. Empty when the task has none: nothing is then asked of the review. */
export function extractCriteria(text: string): string[] {
  const lines = text.slice(0, MAX_SCAN).split('\n')
  const start = lines.findIndex((l) => HEADING.test(l))
  if (start < 0) return []
  const found: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (ANY_HEADING.test(line)) break
    if (line.trim() === '') continue
    const item = ITEM.exec(line)
    if (!item) {
      // A line that continues the item above (indented) belongs to it; anything else ends the list.
      if (/^\s{2,}\S/.test(line) && found.length > 0) {
        found[found.length - 1] = clean(`${found[found.length - 1]} ${line}`)
        continue
      }
      break
    }
    const criterion = clean(item[1] ?? '')
    if (criterion) found.push(criterion)
    if (found.length >= MAX_CRITERIA) break
  }
  return found
}

/**
 * What the review's `criteria` list says against the criteria the code found. One entry for each, by number: a missing entry, an answer
 * that is not `met`, or a `met` without a piece of evidence is a finding. The criterion's text in the finding is the task's, never the model's.
 */
export function criteriaFindings(output: string, criteria: readonly string[]): string[] {
  if (criteria.length === 0) return []
  const block = lastFencedBlock(output, 'verification')
  let list: unknown
  try {
    list = block === undefined ? undefined : (JSON.parse(block) as { criteria?: unknown } | null)?.criteria
  } catch {
    list = undefined
  }
  const answers = new Map<number, { status: string; evidence: string }>()
  if (Array.isArray(list)) {
    for (const entry of list.slice(0, MAX_CRITERIA * 2)) {
      const e = entry as { n?: unknown; status?: unknown; evidence?: unknown } | null
      if (!e || typeof e.n !== 'number' || !Number.isInteger(e.n) || typeof e.status !== 'string') continue
      answers.set(e.n, { status: e.status.toLowerCase(), evidence: typeof e.evidence === 'string' ? e.evidence.trim() : '' })
    }
  }
  const findings: string[] = []
  criteria.forEach((criterion, index) => {
    const n = index + 1
    const answer = answers.get(n)
    if (!answer) findings.push(`The review did not answer criterion ${n}: ${criterion}`)
    else if (answer.status === 'unmet') findings.push(`Criterion ${n} is not done: ${criterion}`)
    else if (answer.status === 'partial') findings.push(`Criterion ${n} is only partly done: ${criterion}`)
    else if (answer.status !== 'met') findings.push(`The review gave no clear answer for criterion ${n}: ${criterion}`)
    else if (answer.evidence.length === 0) findings.push(`Criterion ${n} is marked done without a file or a test that shows it: ${criterion}`)
  })
  return findings.slice(0, 20)
}
