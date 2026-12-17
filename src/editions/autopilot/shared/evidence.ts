import type { RunEvent } from '@shared/domain'
import { inertInline } from '@shared/follow-ups'
import { classifyByRules, isVerificationCategory, VERIFICATION_LABEL, type VerificationCategory } from '@shared/verification'
import { sensitiveReason } from './review-fix'

/**
 * What was checked on one commit of a pull request (ADR-0105). Built from a run's stored events and the paths it changed, never from a
 * model's words about itself. The merge gate asks for it on the commit it would merge: no record is not a pass.
 */

export type RiskBand = 'low' | 'medium' | 'high'

export interface Evidence {
  /** The commit the pull request had when this was recorded. */
  sha: string
  at: number
  /** `work` is the run that built the change, `fix` a run that changed it afterwards. */
  source: 'work' | 'fix'
  passed: VerificationCategory[]
  failed: VerificationCategory[]
  /** Things the task coverage found that nobody asked for. They never fail a check; a solo project's merge waits for a person when there are any (ADR-0145). */
  warnings: string[]
  paths: string[]
  risk: RiskBand
  riskReasons: string[]
}

const MAX_PATHS = 200
const MAX_WARNINGS = 10
export const MAX_EVIDENCE = 8

const MANY_FILES = 12
const VERY_MANY_FILES = 40

/**
 * How much could go wrong if this change is wrong, from facts only: the categories the task needed, the paths it touches, how many.
 * It informs a person and the gate; it never lets anything past a check.
 */
export function riskBand(input: { categories: readonly VerificationCategory[]; paths: readonly string[] }): { band: RiskBand; reasons: string[] } {
  const high: string[] = []
  const medium: string[] = []
  const themed = new Set<VerificationCategory>([...input.categories, ...classifyByRules('', input.paths).map((h) => h.category)])
  if (themed.has('security')) high.push('it touches security-sensitive code')
  const sensitive = input.paths.map(sensitiveReason).find((r): r is string => !!r)
  if (sensitive) high.push(`it changes ${sensitive}`)
  if (input.paths.length > VERY_MANY_FILES) high.push(`it changes ${input.paths.length} files`)
  for (const c of ['data', 'api', 'dependencies', 'architecture', 'performance'] as const) if (themed.has(c)) medium.push(`it touches ${VERIFICATION_LABEL[c].toLowerCase()}`)
  if (input.paths.length > MANY_FILES) medium.push(`it changes ${input.paths.length} files`)
  if (high.length > 0) return { band: 'high', reasons: high }
  if (medium.length > 0) return { band: 'medium', reasons: medium }
  return { band: 'low', reasons: [] }
}

/**
 * The evidence of a run's last verification round, for the commit `sha`. Nothing when the run had no round (it checked nothing, so
 * there is nothing to show), and `failed` is whatever did not pass in that round.
 */
export function evidenceFrom(events: readonly RunEvent[], input: { sha: string; at: number; source: Evidence['source']; paths: readonly string[]; secrets?: readonly string[] }): Evidence | undefined {
  let round: Extract<RunEvent, { type: 'verification.round' }> | undefined
  for (const e of events) if (e.type === 'verification.round') round = e
  if (!round) return undefined
  const known = round.results.filter((r) => isVerificationCategory(r.category))
  // A possible credential in the added lines fails the security category for this commit, whatever the model's review said (ADR-0107).
  const secrets = input.secrets ?? []
  const passed = known.filter((r) => r.verdict === 'pass' && !(secrets.length > 0 && r.category === 'security')).map((r) => r.category)
  const failed = known.filter((r) => r.verdict !== 'pass').map((r) => r.category)
  if (secrets.length > 0 && !failed.includes('security')) failed.push('security')
  const warnings = [...secrets, ...known.flatMap((r) => r.warnings ?? [])].slice(0, MAX_WARNINGS)
  const paths = input.paths.slice(0, MAX_PATHS)
  const risk = riskBand({ categories: known.map((r) => r.category), paths })
  return { sha: input.sha, at: input.at, source: input.source, passed, failed, warnings, paths, risk: risk.band, riskReasons: risk.reasons }
}

/** The newest evidence, keeping a few: a long task does not grow its row for ever. */
export function addEvidence(list: readonly Evidence[] | undefined, next: Evidence): Evidence[] {
  return [...(list ?? []).filter((e) => e.sha !== next.sha), next].slice(-MAX_EVIDENCE)
}

/** The paths two changes both touch (first few). Two pull requests that touch the same file are not merged at the same time. */
export function overlappingPaths(a: readonly string[], b: readonly string[]): string[] {
  const set = new Set(a)
  return b.filter((p) => set.has(p)).slice(0, 5)
}

export interface GateRule {
  /** A path prefix, such as `src/main/`. */
  pathPrefix: string
  /** What must have passed on the commit when the change touches that prefix. */
  category: VerificationCategory
}

/**
 * What the evidence lacks for a merge, in words for a person. Empty when it is enough. A rule can only ask for more: a category the
 * change touched but nobody checked is a "no", and the person decides.
 */
export function evidenceGaps(evidence: Evidence | undefined, headSha: string, rules: readonly GateRule[] = []): string[] {
  // A commit id is 40 hex characters: an empty or odd one on both sides must not read as "the same commit".
  if (!/^[0-9a-f]{40}$/i.test(headSha) || !evidence || evidence.sha.toLowerCase() !== headSha.toLowerCase()) return ['There is no record of the checks for the latest commit.']
  const gaps: string[] = []
  if (evidence.failed.length > 0) gaps.push(`${evidence.failed.map((c) => VERIFICATION_LABEL[c]).join(', ')} did not pass on the latest commit.`)
  for (const rule of rules) {
    // Case-insensitive: `Backend/src/payments/` is the same folder on macOS and Windows.
    const prefix = rule.pathPrefix.toLowerCase()
    if (!evidence.paths.some((p) => p.toLowerCase().startsWith(prefix))) continue
    if (!evidence.passed.includes(rule.category)) gaps.push(`The change touches ${rule.pathPrefix} and ${VERIFICATION_LABEL[rule.category]} has not passed on the latest commit.`)
  }
  return gaps
}

/* -------------------------------------------------------------------------- */
/* The section of the pull request description                                */
/* -------------------------------------------------------------------------- */

const START = '<!-- forgeloop-autopilot:evidence:start -->'
const END = '<!-- forgeloop-autopilot:evidence:end -->'

/** The evidence section: one table of the latest commit, built from checked fields only. Warnings are inert code spans. */
export function renderEvidence(list: readonly Evidence[]): string {
  const latest = list[list.length - 1]
  if (!latest) return ''
  const short = /^[0-9a-f]{7,64}$/i.test(latest.sha) ? latest.sha.slice(0, 7) : 'the latest commit'
  const rows = [
    ...latest.passed.map((c) => `| ${VERIFICATION_LABEL[c]} | passed |`),
    ...latest.failed.map((c) => `| ${VERIFICATION_LABEL[c]} | **not passed** |`)
  ]
  const lines = [
    START,
    '### Checks on the latest commit',
    `<sub>Recorded by Forgeloop Autopilot for ${short}.</sub>`,
    '',
    `Risk: **${latest.risk}**${latest.riskReasons.length > 0 ? ` (${latest.riskReasons.join('; ')})` : ''}`,
    '',
    '| Check | Result |',
    '| --- | --- |',
    ...(rows.length > 0 ? rows : ['| (none recorded) | |'])
  ]
  const warnings = latest.warnings.map(inertInline).filter(Boolean)
  if (warnings.length > 0) lines.push('', 'Added beyond the task (it did not fail the checks; with no approval required, a person approves it before merge):', ...warnings.map((w) => `- ${w}`))
  lines.push(END)
  return lines.join('\n')
}

/** The description with its evidence section put in or replaced: exactly one section, the rest untouched. */
export function withEvidence(body: string, list: readonly Evidence[]): string {
  const start = body.indexOf(START)
  let cleaned = body
  if (start >= 0) {
    const end = body.indexOf(END, start)
    cleaned = end < 0 ? body.slice(0, start) : body.slice(0, start) + body.slice(end + END.length)
  }
  cleaned = cleaned.trimEnd()
  const section = renderEvidence(list)
  return section ? `${cleaned}${cleaned ? '\n\n' : ''}${section}\n` : cleaned
}
