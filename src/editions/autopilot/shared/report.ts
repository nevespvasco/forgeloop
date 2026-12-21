import type { Run, RunEvent, StepRun } from '@shared/domain'
import { ADDRESS_IN_USE_MARK, NO_CHANGE_MARK } from '@shared/autopilot-helpers'
import { VERIFICATION_LABEL, isVerificationCategory, type VerificationCategory } from '@shared/verification'

/**
 * What happened in a task's run, round by round: what each round of a loop cost, which checks failed in it and why the task stopped.
 * Pure and zod-free, built only from what the run recorded (no model call), so a person can see how a task ended up where it is.
 */

export interface RoundReport {
  round: number
  /** The checks that failed in this round; `null` when the run kept no verdicts for it (a round copied from an earlier run). */
  failing: VerificationCategory[] | null
  tokens: number
  ms: number
  /** What the failing checks said, a few lines, as recorded. A command's last output is in here, so it is text to show and nothing else. */
  findings?: string[]
}

/** Why a loop stopped when no further round could help (ADR-0169): fixed words chosen from the engine's own line, never from a model. */
export interface StopReport {
  kind: 'address-in-use' | 'no-change'
  title: string
  /** What the person does next. */
  next: string
}

export const MAX_ROUND_FINDINGS = 6
export const MAX_ROUND_FINDING_CHARS = 400

/** The stop a run's error names, if it is one of the two that mean "more rounds cannot help". */
export function stopOf(error: string | undefined): StopReport | undefined {
  if (!error) return undefined
  if (error.includes(ADDRESS_IN_USE_MARK))
    return { kind: 'address-in-use', title: 'A test could not start: an address it needs is taken', next: 'The code was not at fault and was not tested. Stop the program that holds the address (the last output below names it), then resume: the work goes on from the checks.' }
  if (error.includes(NO_CHANGE_MARK))
    return { kind: 'no-change', title: 'The same check failed again and nothing was changed', next: 'Another round would run the same command on the same files. Read the last output below, then write to the task what to change, or fix what the command needs on this machine and resume.' }
  return undefined
}

export interface LoopReport {
  loop: string
  rounds: RoundReport[]
}

export interface TaskReport {
  loops: LoopReport[]
  totalTokens: number
  totalMs: number
  /** The step that used most tokens, by id, with its share of all the tokens of the rounds. */
  costliest?: { stepId: string; share: number }
  /** Set when the run stopped because no further round could help. */
  stop?: StopReport
  /** What a person should know before pressing Resume, in the order of how much it matters. */
  notes: string[]
}

const ROUND = /^([^#/]+)#(\d+)\/(.+)$/
const tokensOf = (s: Pick<StepRun, 'usage'>): number => (s.usage ? s.usage.inputTokens + s.usage.outputTokens : 0)

export const formatMs = (ms: number): string => {
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} s`
  const m = Math.round(ms / 60_000)
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`
}
export const formatTokens = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))

export function buildTaskReport(run: Pick<Run, 'stepRuns' | 'status' | 'error' | 'usage'> & Partial<Pick<Run, 'resumedFrom' | 'startedAt' | 'finishedAt'>>, events: readonly RunEvent[]): TaskReport {
  const verdicts = new Map<string, VerificationCategory[]>()
  const said = new Map<string, string[]>()
  for (const event of events) {
    if (event.type !== 'verification.round') continue
    const failed = event.results.filter((r) => r.verdict === 'fail' && isVerificationCategory(r.category))
    verdicts.set(`${event.path}#${event.round}`, failed.map((r) => r.category))
    const findings = failed
      .flatMap((r) => (Array.isArray(r.findings) ? r.findings : []))
      .filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
      .slice(0, MAX_ROUND_FINDINGS)
      .map((f) => (f.length > MAX_ROUND_FINDING_CHARS ? `${f.slice(0, MAX_ROUND_FINDING_CHARS - 1)}…` : f))
    if (findings.length > 0) said.set(`${event.path}#${event.round}`, findings)
  }
  const byLoop = new Map<string, Map<number, { tokens: number; from: number; to: number }>>()
  const byStep = new Map<string, number>()
  let roundTokens = 0
  for (const step of run.stepRuns) {
    const m = ROUND.exec(step.path)
    // A container's usage is its children's: counting both would double it.
    if (!m || step.kind === 'loop' || step.kind === 'parallel') continue
    const loop = m[1] as string
    const round = Number(m[2])
    const rounds = byLoop.get(loop) ?? new Map<number, { tokens: number; from: number; to: number }>()
    const cell = rounds.get(round) ?? { tokens: 0, from: Infinity, to: 0 }
    const used = tokensOf(step)
    cell.tokens += used
    if (step.startedAt) cell.from = Math.min(cell.from, step.startedAt)
    if (step.finishedAt) cell.to = Math.max(cell.to, step.finishedAt)
    rounds.set(round, cell)
    byLoop.set(loop, rounds)
    byStep.set(step.stepId, (byStep.get(step.stepId) ?? 0) + used)
    roundTokens += used
  }
  const loops: LoopReport[] = [...byLoop.entries()].map(([loop, rounds]) => ({
    loop,
    rounds: [...rounds.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([round, cell]) => {
        const findings = said.get(`${loop}#${round}`)
        return { round, failing: verdicts.get(`${loop}#${round}`) ?? null, tokens: cell.tokens, ms: cell.to > cell.from ? cell.to - cell.from : 0, ...(findings ? { findings } : {}) }
      })
  }))
  const totalMs = run.startedAt ? (run.finishedAt ?? run.startedAt) - run.startedAt : 0
  const top = [...byStep.entries()].sort((a, b) => b[1] - a[1])[0]
  const report: TaskReport = {
    loops,
    totalTokens: run.usage.inputTokens + run.usage.outputTokens,
    totalMs,
    ...(top && roundTokens > 0 ? { costliest: { stepId: top[0], share: top[1] / roundTokens } } : {}),
    notes: []
  }
  const stop = run.status === 'failed' ? stopOf(run.error) : undefined
  if (stop) report.stop = stop
  const verify = loops.find((l) => l.loop === 'verify')?.rounds ?? []
  if (run.error) report.notes.push(run.error)
  const known = verify.filter((r) => r.failing)
  if (known.length >= 3) {
    const last = known.slice(-3).map((r) => r.failing as VerificationCategory[])
    const distinct = new Set(last.flat())
    if (distinct.size > 1 && last.every((r) => r.length > 0))
      report.notes.push(`The checks that fail change from round to round (${[...distinct].map((c) => VERIFICATION_LABEL[c]).join(', ')}): reviewers find something new each time, so more rounds are unlikely to settle it. Say what to leave out, or what matters most.`)
  }
  if (verify.length >= 4 && report.costliest) report.notes.push(`${verify.length} rounds in this run; the step "${report.costliest.stepId}" used ${Math.round(report.costliest.share * 100)}% of the tokens in them.`)
  if (run.resumedFrom) report.notes.push('This run continues an earlier one: the rounds above include the ones it copied, but their checks were not kept.')
  return report
}
