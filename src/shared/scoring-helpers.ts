/**
 * Rubric scoring (ADR-0147), the parts both the core and the renderer use. Zod-free.
 *
 * A scorer is a rubric and a fixed set of labels, each worth a number. After a run has ended, a sampled share of its runs is shown to a
 * cheap model, which answers with one label. The answer is hostile: only a label from the list counts, the reason is inert text, and
 * anything else is "no score", never a score. Nothing starts from a score.
 */
import { inertText } from './manager'

export const MAX_SCORERS = 4
export const MIN_SCORE_LABELS = 2
export const MAX_SCORE_LABELS = 6
export const MAX_RUBRIC_CHARS = 4_000
export const MAX_SCORE_REASON_CHARS = 300
export const SCORE_LABEL = /^[a-z0-9][a-z0-9-]{0,29}$/
/** How many score records `scores.json` keeps, newest first. */
export const MAX_SCORE_RECORDS = 2_000

export interface ScoreLabelLike {
  value: string
  score: number
  description?: string
}

export const SCORE_BLOCK_RULE = [
  'Answer with exactly one fenced block and nothing else:',
  '```score',
  'label: <one of the labels>',
  'reason: <one sentence>',
  '```'
].join('\n')

/**
 * The label and reason in a scorer's answer, or undefined. Reads the last ```score block only; the label must be one of `labels`
 * exactly (case aside). The reason is made inert and capped.
 */
export function parseScoreAnswer(text: string, labels: readonly ScoreLabelLike[]): { label: string; score: number; reason?: string } | undefined {
  if (typeof text !== 'string' || text.length > 50_000) return undefined
  const blocks = [...text.matchAll(/```score[^\S\n]*\n([\s\S]*?)```/g)]
  const body = blocks.at(-1)?.[1]
  if (body === undefined) return undefined
  let label: string | undefined
  let reason: string | undefined
  for (const line of body.split('\n').slice(0, 10)) {
    const m = /^\s*(label|reason)\s*:\s*(.*)$/i.exec(line)
    if (!m) continue
    const key = m[1]?.toLowerCase()
    const value = (m[2] ?? '').trim()
    if (key === 'label' && label === undefined) label = value.toLowerCase().replace(/^["'`]|["'`]$/g, '')
    if (key === 'reason' && reason === undefined) reason = value
  }
  const hit = labels.find((l) => l.value === label)
  if (!hit) return undefined
  const why = reason ? inertText(reason, MAX_SCORE_REASON_CHARS) : ''
  return { label: hit.value, score: hit.score, ...(why ? { reason: why } : {}) }
}

/** Whether this run is one of the sampled share. `random` returns a number in [0, 1). */
export function sampled(sampling: number | undefined, random: () => number): boolean {
  const share = Math.max(0, Math.min(100, Math.floor(sampling ?? 0)))
  return share > 0 && random() * 100 < share
}

/** What is wrong with a scorer, in words, or undefined. */
export function scorerProblem(scorer: { name: string; rubric: string; labels: readonly ScoreLabelLike[]; passingScore: number }): string | undefined {
  if (!scorer.name.trim()) return 'Give the scorer a name.'
  if (!scorer.rubric.trim()) return 'Write what a good result looks like.'
  if (scorer.labels.length < MIN_SCORE_LABELS) return `Give at least ${MIN_SCORE_LABELS} labels.`
  const values = scorer.labels.map((l) => l.value)
  if (new Set(values).size !== values.length) return 'Two labels have the same name.'
  if (values.some((v) => !SCORE_LABEL.test(v))) return 'Labels are lower-case words, digits and dashes.'
  if (!scorer.labels.some((l) => l.score >= scorer.passingScore)) return 'No label reaches the passing score.'
  return undefined
}

/** Average score and pass rate over records that have a score. */
export function scoreAverage(records: readonly { score?: number; passed?: boolean }[]): { count: number; mean?: number; passRate?: number } {
  const scored = records.filter((r) => typeof r.score === 'number')
  if (scored.length === 0) return { count: 0 }
  const mean = scored.reduce((n, r) => n + (r.score ?? 0), 0) / scored.length
  const passRate = scored.filter((r) => r.passed).length / scored.length
  return { count: scored.length, mean, passRate }
}
