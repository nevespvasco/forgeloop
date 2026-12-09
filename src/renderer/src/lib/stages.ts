import type { ProviderView, Run, Step, StepKind, StepRun, StepRunStatus } from '@shared/domain'
import { isModelStepKind, resolveStepModel } from '@shared/model-strategy'
import { currentLevels } from './levels'
import { modelLabel, stepDurationMs } from './runs'
import { summarizeGroup, type TimelineNode } from './timeline'

/**
 * Pure model of the stage strip at the top of a run: one card per top-level step, in order, with its live
 * status, how long it took, and the model(s) it used or is expected to use. Nothing here touches the DOM.
 */

export interface StageModel {
  /** `Provider · model`, the full label (tooltip). */
  label: string
  /** What the chip shows: the model alone, or the provider when the model is the provider's default. */
  short: string
  /** Not started yet: the model the strategy would pick now; the engine decides when the step starts. */
  expected: boolean
  /** Inside a loop or group with several model steps: the steps that use it. */
  steps?: string[]
}

export interface Stage {
  /** Top-level step path: the timeline item a click opens. */
  path: string
  title: string
  kind: StepKind
  status: StepRunStatus
  durationMs?: number
  /** `Iteration 2 of 5`, `2 of 3 finished`, `exit 1`… */
  detail?: string
  models: StageModel[]
  /** The step the run is on now (running or waiting for approval). */
  current: boolean
}

export interface ExpectedModelContext {
  /** Settings → default provider (not frozen on the run, so today's value). */
  defaultProviderId?: string
  providers: readonly ProviderView[]
}

/** The run-level provider / model override, recovered from a step the engine already resolved through it. */
export function inferredOverride(run: Pick<Run, 'stepRuns'>): { providerId?: string; model?: string } | undefined {
  for (const s of run.stepRuns) {
    if (s.modelSource?.provider !== 'run') continue
    return { providerId: s.providerId, ...(s.modelSource.model === 'run' && s.model ? { model: s.model } : {}) }
  }
  return undefined
}

function shortLabel(providerName: string | undefined, model: string | undefined): string {
  return model?.trim() || providerName || 'default'
}

/**
 * The model a step that has not started would use, by the same resolver the engine runs, against the run's frozen
 * factory and app mapping. Undefined when nothing is chosen yet (the first ready provider is picked at run time).
 */
export function expectedModel(step: Step, run: Pick<Run, 'factory' | 'stepRuns'> & Partial<Pick<Run, 'providerTierModels'>>, ctx: ExpectedModelContext): StageModel | undefined {
  if (!isModelStepKind(step.kind)) return undefined
  const override = inferredOverride(run)
  const resolution = resolveStepModel({
    step,
    factory: run.factory,
    providers: ctx.providers,
    ...(override ? { override } : {}),
    // The tier tables frozen on the run (absent = there were none), never today's Settings.
    ...(run.providerTierModels ? { providerTierModels: run.providerTierModels } : {}),
    // A step on a level that was deleted runs as Auto, as in the engine (ADR-0060).
    levels: currentLevels(),
    ...(ctx.defaultProviderId ? { defaultProviderId: ctx.defaultProviderId } : {})
  })
  if (!resolution.providerId) return undefined
  const providerName = ctx.providers.find((p) => p.id === resolution.providerId)?.name ?? resolution.providerId
  const label = [providerName, resolution.model].filter(Boolean).join(' · ')
  return { label, short: shortLabel(providerName, resolution.model), expected: true }
}

function actualModel(s: StepRun): StageModel | undefined {
  const label = modelLabel(s)
  if (!label) return undefined
  return { label, short: shortLabel(s.providerName ?? s.providerId, s.model), expected: false }
}

/** Leaf steps of a loop or group, in order (a group nested in a loop contributes its children). */
function leaves(step: Step): Step[] {
  return (step.steps ?? []).flatMap((child) => (child.steps?.length ? leaves(child) : [child]))
}

/** Every run of a step inside a group node (all loop iterations, or the group's children), newest last. */
function runsOf(node: TimelineNode, stepId: string): StepRun[] {
  const all = [...node.children.map((c) => c.stepRun), ...node.iterations.flatMap((it) => it.nodes.map((n) => n.stepRun))]
  return all.filter((s) => s.stepId === stepId)
}

/** Distinct models of a loop or group: what ran, then what is expected for the leaves that have not run. */
function groupModels(node: TimelineNode, def: Step | undefined, expect: (step: Step) => StageModel | undefined): StageModel[] {
  const byLabel = new Map<string, StageModel>()
  const add = (model: StageModel | undefined, title: string): void => {
    if (!model) return
    const key = `${model.expected ? '?' : ''}${model.label}`
    const known = byLabel.get(key)
    if (known) known.steps = [...(known.steps ?? []), title]
    else byLabel.set(key, { ...model, steps: [title] })
  }
  if (def) {
    for (const leaf of leaves(def)) {
      if (!isModelStepKind(leaf.kind) || leaf.disabled) continue
      const ran = runsOf(node, leaf.id).map(actualModel).filter((m): m is StageModel => m !== undefined)
      add(ran.at(-1) ?? expect(leaf), leaf.title)
    }
  } else {
    for (const s of [...node.children, ...node.iterations.flatMap((it) => it.nodes)]) add(actualModel(s.stepRun), s.stepRun.title)
  }
  const models = [...byLabel.values()]
  // A single model for the whole group needs no "used by" list.
  if (models.length === 1 && models[0]) delete models[0].steps
  return models
}

function detailOf(node: TimelineNode, def: Step | undefined): string | undefined {
  const step = node.stepRun
  if (step.status === 'skipped') return step.skipReason
  if (step.kind === 'loop') {
    const iteration = node.iterations.at(-1)?.iteration
    if (iteration === undefined) return def?.maxIterations ? `Up to ${def.maxIterations} iterations` : undefined
    return def?.maxIterations ? `Iteration ${iteration} of ${def.maxIterations}` : `Iteration ${iteration}`
  }
  if (step.kind === 'for-each') {
    const c = step.forEach
    if (!c) return def?.forEach ? `Up to ${def.forEach.maxItems} items, ${def.forEach.concurrency} at a time` : 'For each item'
    const failed = c.failed > 0 ? ` · ${c.failed} failed` : ''
    if (step.status === 'running' || step.status === 'awaiting-approval') return `${node.iterations.length} of ${c.total} items started${failed}`
    return `${c.done} of ${c.total} items done${failed}${c.dropped ? ` · ${c.dropped} left out` : ''}`
  }
  if (step.kind === 'parallel' && node.children.length > 0) {
    // Progress while it runs; before and after, how wide the group is.
    if (step.status === 'pending' || step.status === 'succeeded') return `${node.children.length} in parallel`
    const summary = summarizeGroup(node.children.map((c) => c.stepRun))
    const finished = summary.total - (summary.counts.pending ?? 0) - (summary.counts.running ?? 0) - (summary.counts['awaiting-approval'] ?? 0)
    return `${finished} of ${summary.total} finished`
  }
  if ((step.kind === 'command' || step.kind === 'device') && step.exitCode !== undefined) return step.exitCode === null ? 'killed' : `exit ${step.exitCode}`
  if (step.retries) return `${step.retries} ${step.retries === 1 ? 'retry' : 'retries'}`
  return undefined
}

/** One stage per top-level timeline node. */
export function buildStages(
  run: Pick<Run, 'factory' | 'stepRuns'> & Partial<Pick<Run, 'providerTierModels'>>,
  timeline: readonly TimelineNode[],
  now: number,
  ctx: ExpectedModelContext
): Stage[] {
  const defs = new Map(run.factory.steps.map((s) => [s.id, s]))
  const expect = (step: Step): StageModel | undefined => expectedModel(step, run, ctx)
  let currentTaken = false

  return timeline.map((node): Stage => {
    const step = node.stepRun
    const def = defs.get(step.stepId)
    const isGroup = step.kind === 'loop' || step.kind === 'parallel' || step.kind === 'for-each'
    let models: StageModel[] = []
    if (isGroup) models = groupModels(node, def, expect)
    else if (step.status !== 'skipped') {
      const model = actualModel(step) ?? (step.status === 'pending' && def ? expect(def) : undefined)
      if (model) models = [model]
    }
    const live = step.status === 'running' || step.status === 'awaiting-approval'
    const current = live && !currentTaken
    if (current) currentTaken = true
    const durationMs = step.status === 'skipped' ? undefined : stepDurationMs(step, now)
    const detail = detailOf(node, def)
    return {
      path: step.path,
      title: step.title,
      kind: step.kind,
      status: step.status,
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(detail ? { detail } : {}),
      models,
      current
    }
  })
}
