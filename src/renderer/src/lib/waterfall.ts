import type { Run, StepRun, StepRunStatus, StepKind } from '@shared/domain'

export interface WaterfallBar {
  path: string
  title: string
  kind: StepKind
  status: StepRunStatus
  /** Nesting level: a step inside a loop iteration or a parallel group is deeper. */
  depth: number
  /** Milliseconds from the run's start. */
  startMs: number
  durationMs: number
  tokens: number
  costUsd: number | undefined
  /** Where the bar sits on the axis, as percentages of the whole run. */
  left: number
  width: number
}

export interface Waterfall {
  bars: WaterfallBar[]
  /** Length of the axis in milliseconds. */
  totalMs: number
}

const depthOf = (path: string): number => path.split('/').length - 1

/**
 * The run laid out on one time axis: every step that has started becomes a bar from its start to its end (a running
 * step to `now`). Order follows the start times, so loop iterations and parallel branches stack where they overlap.
 */
export function buildWaterfall(run: Pick<Run, 'startedAt' | 'finishedAt' | 'stepRuns'>, now: number): Waterfall {
  const started = run.stepRuns.filter((s): s is StepRun & { startedAt: number } => s.startedAt !== undefined)
  const end = Math.max(
    run.finishedAt ?? now,
    ...started.map((s) => s.finishedAt ?? now),
    run.startedAt + 1
  )
  const totalMs = Math.max(1, end - run.startedAt)
  const bars = started
    .map<WaterfallBar>((s) => {
      const startMs = Math.max(0, s.startedAt - run.startedAt)
      const durationMs = Math.max(0, (s.finishedAt ?? now) - s.startedAt)
      return {
        path: s.path,
        title: s.title,
        kind: s.kind,
        status: s.status,
        depth: depthOf(s.path),
        startMs,
        durationMs,
        tokens: s.usage ? s.usage.inputTokens + s.usage.outputTokens : 0,
        costUsd: s.usage?.costUsd,
        left: (startMs / totalMs) * 100,
        // A bar that is too thin to see still has to be there to click.
        width: Math.max(0.6, (durationMs / totalMs) * 100)
      }
    })
    .sort((a, b) => a.startMs - b.startMs || a.depth - b.depth)
  return { bars, totalMs }
}

/** The tick marks under the axis: 0 and a few round fractions of the total. */
export function axisTicks(totalMs: number, count = 4): { left: number; ms: number }[] {
  return Array.from({ length: count + 1 }, (_, i) => ({ left: (i / count) * 100, ms: (totalMs * i) / count }))
}
