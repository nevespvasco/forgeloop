import type { LoopEnd, Run, RunStatus, RunTrigger, StepRun, StepRunStatus } from '@shared/domain'

export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  running: 'Running',
  'awaiting-approval': 'Needs approval',
  succeeded: 'Succeeded',
  failed: 'Failed',
  cancelled: 'Cancelled'
}

export const STEP_STATUS_LABEL: Record<StepRunStatus, string> = {
  pending: 'Pending',
  running: 'Running',
  'awaiting-approval': 'Needs approval',
  succeeded: 'Succeeded',
  failed: 'Failed',
  skipped: 'Skipped',
  cancelled: 'Cancelled'
}

export function runDurationMs(run: Pick<Run, 'startedAt' | 'finishedAt'>, now: number): number {
  return (run.finishedAt ?? now) - run.startedAt
}

export function stepDurationMs(step: StepRun, now: number): number | undefined {
  if (step.startedAt === undefined) return undefined
  return (step.finishedAt ?? now) - step.startedAt
}

/** `Provider · model` for one step run, or undefined when it never reached a provider. */
export function modelLabel(step: Pick<StepRun, 'providerName' | 'providerId' | 'model'>): string | undefined {
  const label = [step.providerName ?? step.providerId, step.model].filter(Boolean).join(' · ')
  return label || undefined
}

/** Distinct `Provider · model` labels used by a run, in first-use order (same shape as `RunSummary.models`). */
export function modelLabelsUsed(run: Run): string[] {
  return [...new Set(run.stepRuns.map(modelLabel).filter((l): l is string => !!l))]
}

export const TRIGGER_LABEL: Record<RunTrigger, string> = {
  manual: 'Manual',
  rerun: 'Re-run',
  resume: 'Resumed',
  schedule: 'Scheduled',
  ci: 'Failing checks',
  acp: 'Editor',
  autopilot: 'Autopilot'
}

/** Triggers worth a badge (a plain manual start is the default and stays quiet). */
export function triggerBadge(trigger: RunTrigger | undefined): { label: string; icon: 'refresh' | 'skip' | 'clock' | 'zap' } | undefined {
  switch (trigger) {
    case 'rerun':
      return { label: TRIGGER_LABEL.rerun, icon: 'refresh' }
    case 'resume':
      return { label: TRIGGER_LABEL.resume, icon: 'skip' }
    case 'schedule':
      return { label: TRIGGER_LABEL.schedule, icon: 'clock' }
    case 'ci':
      return { label: TRIGGER_LABEL.ci, icon: 'zap' }
    case 'autopilot':
      return { label: TRIGGER_LABEL.autopilot, icon: 'zap' }
    default:
      return undefined
  }
}

/** A finished run that stopped early can continue from where it stopped. */
export function canResume(run: Pick<Run, 'status'>): boolean {
  return run.status === 'failed' || run.status === 'cancelled'
}

/** The engine fails a run with a "Budget exceeded" message when a factory budget is passed. */
export function isBudgetExceeded(run: Pick<Run, 'status' | 'error'>): boolean {
  return run.status === 'failed' && /budget exceeded/i.test(run.error ?? '')
}

/** Steps whose output may contain proposed files. */
export function canProduceArtifacts(step: StepRun): boolean {
  return step.status === 'succeeded' && ['generate', 'refine', 'custom'].includes(step.kind)
}

/** The engine stops retrying a step after this many rejections with "Reject & retry". */
export const MAX_STEP_RETRIES = 5

/** Text for the chip on a step that was re-run after a rejection. */
export function retryLabel(retries: number): string {
  return `${retries} ${retries === 1 ? 'retry' : 'retries'}`
}

/** Short description of a finished command's exit status. */
export function exitLabel(exitCode: number | null | undefined): { text: string; tone: 'success' | 'warning' | 'error' } | undefined {
  if (exitCode === undefined) return undefined
  if (exitCode === null) return { text: 'killed', tone: 'error' }
  return { text: `exit ${exitCode}`, tone: exitCode === 0 ? 'success' : 'warning' }
}

/**
 * One entry per file, the last one proposed. A loop can propose the same file in every pass, and only the final
 * version is what the user wants on disk, so "Apply all" uses this and the earlier versions stay available one by one.
 * Order follows each file's last appearance.
 */
export function latestPerFile<T extends { file: string }>(items: readonly T[]): T[] {
  const last = new Map<string, number>()
  items.forEach((item, index) => last.set(item.file, index))
  return items.filter((item, index) => last.get(item.file) === index)
}

/** A sentence about why a loop stopped repeating. A loop that hit its limit is a warning: nothing says it converged. */
export function describeLoopEnd(end: LoopEnd): { tone: 'success' | 'warning' | 'neutral'; text: string } {
  const passes = (n: number): string => `${n} ${n === 1 ? 'pass' : 'passes'}`
  if (end.reason === 'stop-text') return { tone: 'success', text: `Stopped after pass ${end.iterations}: "${end.stopText}" appeared in the output.` }
  if (end.reason === 'verified') return { tone: 'success', text: `Every selected check passed in pass ${end.iterations}.` }
  if (end.reason === 'held') return { tone: 'warning', text: `Stopped after ${passes(end.iterations)}: every check had passed, and then a last review disagreed. The pull request waits for a person.` }
  if (end.reason === 'items') return { tone: 'success', text: `Every slice was built, in ${passes(end.iterations)}.` }
  if (end.reason === 'judged') return { tone: 'success', text: `Stopped after pass ${end.iterations}: the AI said yes to “${end.stopQuestion ?? ''}”.` }
  if (end.reason === 'limit') {
    const waitedFor = [end.stopText ? `"${end.stopText}" appearing` : '', end.stopQuestion ? `the AI saying yes to “${end.stopQuestion}”` : ''].filter(Boolean).join(' or ')
    return { tone: 'warning', text: `Reached the limit of ${passes(end.iterations)} without ${waitedFor || 'a stop'}, so the loop may not have finished its job.` }
  }
  return { tone: 'neutral', text: end.iterations === 1 ? 'Ran 1 pass.' : `Ran all ${passes(end.iterations)}.` }
}

/** The short form for a loop's header, where the full sentence does not fit. Nothing for a loop that simply ran every pass. */
export function loopEndBadge(end: LoopEnd): { tone: 'success' | 'warning'; text: string } | undefined {
  if (end.reason === 'stop-text' || end.reason === 'judged' || end.reason === 'verified') return { tone: 'success', text: `Stopped at pass ${end.iterations}` }
  if (end.reason === 'items') return { tone: 'success', text: 'All slices built' }
  if (end.reason === 'held') return { tone: 'warning', text: 'Needs a person' }
  if (end.reason === 'limit') return { tone: 'warning', text: 'Limit reached' }
  return undefined
}

/** What a slice loop's ledger says, for the step's header and its list (ADR-0133). Titles are model text: show them as plain text. */
export function describeLedger(ledger: NonNullable<StepRun['ledger']>): { built: number; total: number; caption: string; rows: { title: string; state: 'built' | 'failing' | 'current' | 'waiting' }[] } {
  const current = ledger.items.findIndex((_, i) => !ledger.done.includes(i))
  const rows = ledger.items.map((item, i) => ({
    title: `${i + 1}. ${item.title}`,
    state: ledger.failedChecks.includes(i) ? ('failing' as const) : ledger.done.includes(i) ? ('built' as const) : i === current ? ('current' as const) : ('waiting' as const)
  }))
  const failing = ledger.failedChecks.length
  const caption = `${ledger.done.length} of ${ledger.items.length} slices built${failing > 0 ? `, ${failing} with the project checks still failing` : ''}`
  return { built: ledger.done.length, total: ledger.items.length, caption, rows }
}

/** How full an agent's context is: against what the Claude CLI fills before it compacts when known, else against the whole window. */
export function describeContext(context: NonNullable<StepRun['context']>): { value: number; max: number; text: string } {
  const k = (n: number): string => `${Math.round(n / 1000)}k`
  if (context.compactWindow) {
    const max = context.compactWindow
    return { value: Math.min(context.used, max), max, text: `${k(context.used)} of the ${k(max)} the CLI fills before it compacts` }
  }
  const pct = context.size > 0 ? Math.round((context.used / context.size) * 100) : 0
  return { value: Math.min(context.used, context.size), max: Math.max(1, context.size), text: `${pct}% used` }
}
