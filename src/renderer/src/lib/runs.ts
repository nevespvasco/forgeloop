import type { Run, RunStatus, RunTrigger, StepRun, StepRunStatus } from '@shared/domain'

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
  ci: 'Failing checks'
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
