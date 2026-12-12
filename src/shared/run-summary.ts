import type { Run, RunSummary } from './domain'
import { followUpsOf, isOpenFollowUp } from './follow-ups'

/** The small history-list row of a run (what `summary.json` holds and what every store lists). */
export function summarizeRun(run: Run): RunSummary {
  const failed = run.stepRuns.find((s) => s.status === 'failed')
  const openFollowUps = followUpsOf(run).filter(isOpenFollowUp).length
  const models: string[] = []
  for (const step of run.stepRuns) {
    if (!step.providerName) continue
    const label = step.model ? `${step.providerName} · ${step.model}` : step.providerName
    if (!models.includes(label)) models.push(label)
  }
  return {
    id: run.id,
    factoryId: run.factoryId,
    factoryName: run.factoryName,
    status: run.status,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    usage: run.usage,
    input: run.input.slice(0, 280),
    stepCount: run.stepRuns.length,
    failedStep: failed?.title,
    models,
    ...(run.trigger ? { trigger: run.trigger } : {}),
    ...(run.origin ? { origin: run.origin } : {}),
    ...(run.requestId ? { requestId: run.requestId } : {}),
    ...(run.factory?.projectId ? { projectId: run.factory.projectId } : {}),
    ...(run.archivedAt ? { archivedAt: run.archivedAt } : {}),
    ...(openFollowUps > 0 ? { openFollowUps } : {})
  }
}
