import type { ApprovalGateKind, Run, RunEvent, RunStatus, StepRun, Usage } from '@shared/domain'
import type { FollowUp } from '@shared/follow-ups'

/** `command`: a CLI provider paused a model step to ask whether it may run something (ADR-0034). */
export type ApprovalGate = ApprovalGateKind

/** A run plus UI-only state that the domain model does not carry. */
/** Finished runs kept in the live store (the newest by last touch); active runs are always kept. */
export const MAX_FINISHED_LIVE = 20

/**
 * Drops the least recently touched finished runs beyond `keep`, so a long session does not hold every viewed run's
 * full step output. A dropped run is fetched again if it is opened. Returns `live` itself when nothing is dropped.
 */
export function pruneLive(live: Record<string, LiveRun>, touchedAt: ReadonlyMap<string, number>, keep = MAX_FINISHED_LIVE): Record<string, LiveRun> {
  const finished = Object.values(live).filter((l) => l.run.status !== 'running' && l.run.status !== 'awaiting-approval')
  if (finished.length <= keep) return live
  const next = { ...live }
  for (const { run } of finished.sort((a, b) => (touchedAt.get(b.run.id) ?? 0) - (touchedAt.get(a.run.id) ?? 0)).slice(keep)) delete next[run.id]
  return next
}

export interface LiveRun {
  run: Run
  /** Open approval gates, keyed by `StepRun.path`. */
  gates: Record<string, ApprovalGate>
}

function placeholderStep(path: string): StepRun {
  const stepId = path.slice(path.lastIndexOf('/') + 1)
  const iteration = /#(\d+)\//.exec(path)?.[1]
  return {
    path,
    stepId,
    title: stepId,
    kind: 'custom',
    status: 'running',
    output: '',
    ...(iteration ? { iteration: Number(iteration) } : {})
  }
}

function upsertStep(steps: readonly StepRun[], step: StepRun): StepRun[] {
  const index = steps.findIndex((s) => s.path === step.path)
  if (index === -1) return [...steps, step]
  const next = [...steps]
  next[index] = step
  return next
}

function withoutGate(gates: Record<string, ApprovalGate>, path: string): Record<string, ApprovalGate> {
  const { [path]: _removed, ...rest } = gates
  return rest
}

/**
 * Folds one event into a run. Pure: returns the same object when the event changes nothing.
 * `run.started` may be applied with `live === undefined`; any other event for an unknown run is ignored.
 */
export function reduceRunEvent(live: LiveRun | undefined, event: RunEvent): LiveRun | undefined {
  if (event.type === 'run.started') return { run: event.run, gates: {} }
  if (!live) return live
  const { run, gates } = live

  switch (event.type) {
    case 'step.started':
      return { run: { ...run, stepRuns: upsertStep(run.stepRuns, event.step) }, gates }

    case 'step.delta': {
      const existing = run.stepRuns.find((s) => s.path === event.path) ?? placeholderStep(event.path)
      const step: StepRun = { ...existing, output: existing.output + event.text }
      return { run: { ...run, stepRuns: upsertStep(run.stepRuns, step) }, gates }
    }

    case 'step.ledger': {
      const existing = run.stepRuns.find((s) => s.path === event.path) ?? placeholderStep(event.path)
      return { run: { ...run, stepRuns: upsertStep(run.stepRuns, { ...existing, ledger: event.ledger }) }, gates }
    }

    case 'step.plan': {
      const existing = run.stepRuns.find((s) => s.path === event.path) ?? placeholderStep(event.path)
      return { run: { ...run, stepRuns: upsertStep(run.stepRuns, { ...existing, plan: event.entries }) }, gates }
    }

    case 'step.follow-ups': {
      const existing = run.stepRuns.find((s) => s.path === event.path) ?? placeholderStep(event.path)
      return { run: { ...run, stepRuns: upsertStep(run.stepRuns, { ...existing, followUps: event.items }) }, gates }
    }

    // What a person did with a follow-up is kept on the step that reported it, so the run page and the Work tab agree.
    case 'follow-up.started':
    case 'follow-up.dismissed': {
      const mark = (f: FollowUp): FollowUp =>
        f.id !== event.followUpId ? f : event.type === 'follow-up.started' ? { ...f, startedRunId: event.startedRunId } : { ...f, dismissedAt: event.ts }
      const stepRuns = run.stepRuns.map((s) => (s.followUps?.some((f) => f.id === event.followUpId) ? { ...s, followUps: s.followUps.map(mark) } : s))
      return { run: { ...run, stepRuns }, gates }
    }

    case 'step.tool': {
      const existing = run.stepRuns.find((s) => s.path === event.path) ?? placeholderStep(event.path)
      const calls = [...(existing.toolCalls ?? [])]
      const at = calls.findIndex((c) => c.id === event.call.id)
      if (at >= 0) calls[at] = event.call
      else calls.push(event.call)
      return { run: { ...run, stepRuns: upsertStep(run.stepRuns, { ...existing, toolCalls: calls }) }, gates }
    }

    case 'step.finished':
      return {
        run: { ...run, stepRuns: upsertStep(run.stepRuns, event.step) },
        gates: withoutGate(gates, event.step.path)
      }

    case 'approval.requested': {
      const step: StepRun = { ...event.step, status: 'awaiting-approval' }
      return {
        run: { ...run, status: 'awaiting-approval', stepRuns: upsertStep(run.stepRuns, step) },
        gates: { ...gates, [event.path]: event.gate }
      }
    }

    case 'approval.resolved': {
      const nextGates = withoutGate(gates, event.path)
      // "Reject & retry" re-runs the step: the rejected output is discarded and the retry counter goes up.
      // A later `step.started` from the engine carries the authoritative values and replaces these.
      const retried = event.action === 'reject' && event.retry === true
      const stepRuns = run.stepRuns.map((s) => {
        if (s.path !== event.path || s.status !== 'awaiting-approval') return s
        return retried
          ? { ...s, status: 'running' as const, output: '', error: undefined, gate: undefined, retries: (s.retries ?? 0) + 1 }
          : { ...s, status: 'running' as const, pendingCommand: undefined, questions: undefined }
      })
      const status: RunStatus = Object.keys(nextGates).length === 0 ? 'running' : 'awaiting-approval'
      return { run: { ...run, status, stepRuns }, gates: nextGates }
    }

    case 'questions.answered': {
      // The answers go back to the model, which writes the next round: the old answer is dropped until `step.started` brings the fresh one.
      const stepRuns = run.stepRuns.map((s) => (s.path === event.path ? { ...s, output: '', questions: undefined, questionRounds: event.round } : s))
      return { run: { ...run, stepRuns }, gates }
    }

    case 'run.finished':
      return {
        run: {
          ...run,
          status: event.status,
          usage: event.usage,
          finishedAt: event.ts,
          ...(event.error ? { error: event.error } : {})
        },
        gates: {}
      }

    case 'device.ready': {
      const existing = run.stepRuns.find((s) => s.path === event.path)
      if (!existing) return live
      // The first device is the step's `device`; a step with several platforms lists the rest in `devices`.
      const devices = existing.devices && !existing.devices.some((d) => d.id === event.device.id) ? [...existing.devices, event.device] : existing.devices
      return { run: { ...run, stepRuns: upsertStep(run.stepRuns, { ...existing, device: existing.device ?? event.device, ...(devices ? { devices } : {}) }) }, gates }
    }

    case 'web.ready': {
      const existing = run.stepRuns.find((s) => s.path === event.path)
      if (!existing) return live
      return { run: { ...run, stepRuns: upsertStep(run.stepRuns, { ...existing, web: event.web }) }, gates }
    }

    case 'device.action': {
      const existing = run.stepRuns.find((s) => s.path === event.path)
      if (!existing) return live
      const { type: _type, seq: _seq, ts: _ts, runId: _runId, path: _path, ...result } = event
      return { run: { ...run, stepRuns: upsertStep(run.stepRuns, { ...existing, deviceActions: [...(existing.deviceActions ?? []), result] }) }, gates }
    }

    case 'verification.planned':
      return { run: { ...run, verification: { categories: [...event.categories], sources: { ...event.sources } } }, gates }

    // Audit-trail only: nothing on screen is derived from these, so the run stays as it was.
    case 'verification.round':
    case 'step.thought':
    case 'condition.judged':
    case 'policy.decision':
    case 'device.released':
    case 'memory.saved':
    case 'skill.used':
    case 'artifact.applied':
    case 'artifact.refused':
    case 'git.committed':
    case 'git.pushed':
    case 'workspace.created':
    case 'pr.opened':
    case 'ci.watch.added':
    case 'integration.published':
    case 'run.notice':
    case 'run.steer':
      return live

    default:
      return unhandled(event, live)
  }
}

/**
 * Compile-time proof that the `switch` above names every event type: a new `RunEvent` does not build until it is
 * handled. At run time an event from a newer build is ignored rather than crashing the screen.
 */
function unhandled(_event: never, live: LiveRun): LiveRun {
  return live
}

/**
 * True when an event was already applied. Persisted events carry a strictly increasing `seq`; streaming
 * deltas are ephemeral and share the `seq` of the last persisted event, so they may equal it.
 */
export function isStaleEvent(event: RunEvent, lastSeq: number): boolean {
  if (event.type === 'run.started') return false
  return event.type === 'step.delta' ? event.seq < lastSeq : event.seq <= lastSeq
}

/** Open gates implied by an audit trail (used when hydrating a run that is already waiting). */
export function gatesFromEvents(events: readonly RunEvent[]): Record<string, ApprovalGate> {
  const gates: Record<string, ApprovalGate> = {}
  for (const event of events) {
    if (event.type === 'approval.requested') gates[event.path] = event.gate
    else if (event.type === 'approval.resolved' || event.type === 'step.finished') {
      delete gates[event.type === 'step.finished' ? event.step.path : event.path]
    }
  }
  return gates
}

/** Fallback when the audit trail is unavailable: a step with no output yet is waiting before it runs. */
export function inferGate(step: StepRun): ApprovalGate {
  if (step.gate) return step.gate
  if (step.pendingCommand) return 'command'
  return step.output.trim() === '' ? 'before' : 'after'
}

export function isActiveStatus(status: RunStatus): boolean {
  return status === 'running' || status === 'awaiting-approval'
}

/**
 * Prefers the engine's total, falling back to the sum of finished steps while a run is in flight.
 * `costUsd` stays undefined unless at least one step was priced.
 */
export function totalUsage(run: Run): Usage {
  if (run.usage.inputTokens + run.usage.outputTokens > 0) return run.usage
  const sum = run.stepRuns.reduce<Usage>(
    (acc, s) => ({
      inputTokens: acc.inputTokens + (s.usage?.inputTokens ?? 0),
      outputTokens: acc.outputTokens + (s.usage?.outputTokens ?? 0),
      ...(s.usage?.costUsd !== undefined ? { costUsd: (acc.costUsd ?? 0) + s.usage.costUsd } : acc.costUsd !== undefined ? { costUsd: acc.costUsd } : {})
    }),
    { inputTokens: 0, outputTokens: 0 }
  )
  return sum
}
