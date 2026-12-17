import type { Run, Step, StepRun, StepRunStatus } from '@shared/domain'

export interface TimelineNode {
  stepRun: StepRun
  /** Loop steps only: body step runs grouped by iteration. */
  iterations: TimelineIteration[]
  /** Parallel steps only: the children, side by side. */
  children: TimelineNode[]
}

export interface TimelineIteration {
  iteration: number
  nodes: TimelineNode[]
}

function placeholder(step: Step, parentPath?: string): StepRun {
  return {
    path: parentPath ? `${parentPath}/${step.id}` : step.id,
    stepId: step.id,
    title: step.title,
    kind: step.kind,
    status: step.disabled ? 'skipped' : 'pending',
    output: ''
  }
}

function iterationOf(stepRun: StepRun): number {
  if (stepRun.iteration !== undefined) return stepRun.iteration
  return Number(/#(\d+)\//.exec(stepRun.path)?.[1] ?? 1)
}

/** Status of a group derived from its children, used when the engine has not reported the group itself. */
export function groupStatus(children: readonly Pick<StepRun, 'status'>[]): StepRunStatus {
  const has = (s: StepRunStatus): boolean => children.some((c) => c.status === s)
  if (children.length === 0) return 'pending'
  if (has('failed')) return 'failed'
  if (has('awaiting-approval')) return 'awaiting-approval'
  if (has('running')) return 'running'
  if (has('cancelled')) return 'cancelled'
  if (children.every((c) => c.status === 'skipped')) return 'skipped'
  if (children.every((c) => c.status === 'succeeded' || c.status === 'skipped')) return 'succeeded'
  return children.some((c) => c.status !== 'pending') ? 'running' : 'pending'
}

export interface GroupSummary {
  total: number
  counts: Partial<Record<StepRunStatus, number>>
  /** `3 of 4 finished · 1 running`. */
  text: string
}

export function summarizeGroup(children: readonly Pick<StepRun, 'status'>[]): GroupSummary {
  const counts: Partial<Record<StepRunStatus, number>> = {}
  for (const c of children) counts[c.status] = (counts[c.status] ?? 0) + 1
  const finished = (counts.succeeded ?? 0) + (counts.failed ?? 0) + (counts.skipped ?? 0) + (counts.cancelled ?? 0)
  const parts = [`${finished} of ${children.length} finished`]
  if (counts.running) parts.push(`${counts.running} running`)
  if (counts['awaiting-approval']) parts.push(`${counts['awaiting-approval']} awaiting approval`)
  if (counts.failed) parts.push(`${counts.failed} failed`)
  if (counts.skipped) parts.push(`${counts.skipped} skipped`)
  return { total: children.length, counts, text: parts.join(' · ') }
}

/**
 * Runs of a parallel group's children. The engine's path scheme for them is not part of the contract, so
 * a run belongs to the group when its step id is one of the children and its path is either the bare id or
 * ends with `/<id>` (for example `group/child`).
 */
function childRunsOf(group: Step, all: readonly StepRun[], claimed: Set<string>): StepRun[] {
  const ids = new Set((group.steps ?? []).map((c) => c.id))
  const found = new Map<string, StepRun>()
  for (const s of all) {
    if (!ids.has(s.stepId) || s.path.includes('#')) continue
    if (s.path === s.stepId || s.path.endsWith(`/${s.stepId}`)) {
      found.set(s.stepId, s)
      claimed.add(s.path)
    }
  }
  return (group.steps ?? []).map((child) => found.get(child.id) ?? placeholder(child, group.id))
}

/**
 * Builds the vertical timeline: the frozen factory's top-level steps in order (not-yet-started steps
 * show as pending), with loop body runs grouped under their loop and iteration and parallel children
 * under their group.
 */
export function buildTimeline(run: Run): TimelineNode[] {
  const byPath = new Map(run.stepRuns.map((s) => [s.path, s]))
  const nested = run.stepRuns.filter((s) => s.path.includes('#'))
  const claimed = new Set<string>()

  const topLevel = run.factory.steps.map((step): TimelineNode => {
    const stepRun = byPath.get(step.id) ?? placeholder(step)
    if (step.kind === 'parallel') {
      const children = childRunsOf(step, run.stepRuns, claimed).map((c) => ({ stepRun: c, iterations: [], children: [] }))
      const derived = byPath.has(step.id) ? stepRun : { ...stepRun, status: step.disabled ? 'skipped' : groupStatus(children.map((c) => c.stepRun)) }
      return { stepRun: derived as StepRun, iterations: [], children }
    }
    return { stepRun, iterations: [], children: [] }
  })
  const known = new Set(topLevel.map((n) => n.stepRun.path))
  const extras = run.stepRuns
    .filter((s) => !s.path.includes('#') && !known.has(s.path) && !claimed.has(s.path))
    .map((stepRun): TimelineNode => ({ stepRun, iterations: [], children: [] }))

  // A route sent the run back (ADR-0144): steps were reached again as `id@2`, so the timeline follows the order the run went, then the
  // steps it has not reached yet.
  let ordered = [...topLevel, ...extras]
  if (extras.some((n) => /@\d+$/.test(n.stepRun.path))) {
    const byNode = new Map(ordered.map((n) => [n.stepRun.path, n]))
    const seen = run.stepRuns.filter((s) => byNode.has(s.path)).map((s) => byNode.get(s.path) as TimelineNode)
    const reached = new Set(seen.map((n) => n.stepRun.path))
    ordered = [...seen, ...ordered.filter((n) => !reached.has(n.stepRun.path))]
  }

  return ordered.map((node) => {
    // Copies of a for-each step use the same `path#i/` scheme as loop passes, so they group the same way (one per item).
    if (node.stepRun.kind !== 'loop' && node.stepRun.kind !== 'for-each') return node
    const groups = new Map<number, TimelineNode[]>()
    for (const child of nested.filter((s) => s.path.startsWith(`${node.stepRun.path}#`))) {
      const iteration = iterationOf(child)
      groups.set(iteration, [...(groups.get(iteration) ?? []), { stepRun: child, iterations: [], children: [] }])
    }
    const iterations = [...groups.entries()]
      .sort(([a], [b]) => a - b)
      .map(([iteration, nodes]) => ({ iteration, nodes }))
    return { ...node, iterations }
  })
}

/** Every step run, flattened in timeline order (children of a parallel group follow the group). */
export function flattenTimeline(nodes: readonly TimelineNode[]): StepRun[] {
  return nodes.flatMap((n) => [n.stepRun, ...n.children.flatMap((c) => flattenTimeline([c])), ...n.iterations.flatMap((it) => flattenTimeline(it.nodes))])
}
