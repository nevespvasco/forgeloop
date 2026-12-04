import type { TierSuggestion } from '@shared/api'
import type { Factory, KindModels, ModelStepKind, ProviderView, Step, TierModels } from '@shared/domain'
import { MODEL_STEP_KINDS, MODEL_TIERS, type ModelTier } from '@shared/domain-helpers'
import {
  explainModelSource,
  isModelStepKind,
  loopEscalates,
  RECOMMENDED_TIERS,
  resolveStepModel,
  TIER_LABELS,
  type ModelResolution,
  type RecommendedPreset,
  type RecommendedTierPreset
} from '@shared/model-strategy'
import { KIND_META } from './steps'

export interface StepModelRow {
  id: string
  title: string
  /** Loop or parallel group the step sits in. */
  parent?: string
  kind: ModelStepKind
  /** `Provider · model`, or what happens when nothing is chosen. */
  label: string
  reason: string
  notes: string[]
  /** The run would fail at this step (missing or disabled provider). */
  problem?: string
  resolution: ModelResolution
  /** The step's own difficulty tier, and why (ADR-0037). */
  tier?: ModelTier
  tierReason?: string
  /** The tier usually right for the step's kind, shown when the step has none. */
  kindTier?: ModelTier
  /** The step sits in a loop that escalates: what it uses from pass `after + 1` on. */
  escalation?: { after: number; label: string; reason: string; notes: string[]; problem?: string }
}

interface PlanInput {
  factory: Pick<Factory, 'steps' | 'providerId' | 'model' | 'modelStrategy' | 'kindModels'> & Partial<Pick<Factory, 'tierModels'>>
  appKindModels: KindModels | undefined
  appTierModels?: TierModels | undefined
  defaultProviderId: string | undefined
  providers: readonly ProviderView[]
}

/** `Provider · model` for a resolution, and the problem it will hit at run time, if any. */
function describeResolution(resolution: ModelResolution, providers: readonly ProviderView[]): { label: string; problem?: string } {
  const provider = providers.find((p) => p.id === resolution.providerId)
  const model = resolution.model ?? 'provider default'
  const label = resolution.providerId
    ? `${provider?.name ?? resolution.providerId} · ${model}`
    : `First ready provider${resolution.model ? ` · ${resolution.model}` : ''}`
  const problem = !resolution.providerId
    ? undefined
    : !provider
      ? `Provider "${resolution.providerId}" no longer exists; this step will fail.`
      : !provider.enabled
        ? `${provider.name} is disabled; this step will fail until it is enabled.`
        : undefined
  return { label, ...(problem ? { problem } : {}) }
}

/** What every model step of a factory will use and why: the same resolver the engine runs. */
export function stepModelPlan({ factory, appKindModels, appTierModels, defaultProviderId, providers }: PlanInput): StepModelRow[] {
  const rows: StepModelRow[] = []
  const visit = (steps: readonly Step[], parent?: Step): void => {
    for (const step of steps) {
      if (step.steps?.length && (step.kind === 'loop' || step.kind === 'parallel')) {
        visit(step.steps, step)
        continue
      }
      if (!isModelStepKind(step.kind)) continue
      const resolve = (escalate: boolean): ModelResolution =>
        resolveStepModel({ step, ...(escalate ? { escalate } : {}), factory, appKindModels, appTierModels, defaultProviderId, providers })
      const resolution = resolve(false)
      const { label, problem } = describeResolution(resolution, providers)
      let escalation: StepModelRow['escalation']
      if (parent && loopEscalates(parent) && parent.escalateAfter !== undefined) {
        const escalated = resolve(true)
        const described = describeResolution(escalated, providers)
        escalation = {
          after: parent.escalateAfter,
          label: described.label,
          reason: explainModelSource(escalated.source),
          notes: escalated.source.notes ?? [],
          ...(described.problem ? { problem: described.problem } : {})
        }
      }
      const kindTier = RECOMMENDED_TIERS[step.kind]
      rows.push({
        id: step.id,
        title: step.title,
        ...(parent ? { parent: parent.title } : {}),
        kind: step.kind,
        label,
        reason: explainModelSource(resolution.source),
        notes: resolution.source.notes ?? [],
        ...(problem ? { problem } : {}),
        resolution,
        ...(step.tier ? { tier: step.tier } : {}),
        ...(step.tier && step.tierReason ? { tierReason: step.tierReason } : {}),
        ...(kindTier ? { kindTier } : {}),
        ...(escalation ? { escalation } : {})
      })
    }
  }
  visit(factory.steps)
  return rows
}

/** The steps with the one whose id matches given a new tier (or none); nested loop and group bodies included. */
export function setStepTier(steps: readonly Step[], id: string, tier: ModelTier | undefined, reason?: string): Step[] {
  return steps.map((step) => {
    if (step.id === id) {
      const { tier: _tier, tierReason: _reason, ...rest } = step
      return tier ? { ...rest, tier, ...(reason?.trim() ? { tierReason: reason.trim() } : {}) } : rest
    }
    return step.steps ? { ...step, steps: setStepTier(step.steps, id, tier, reason) } : step
  })
}

/** Every model step, loop and group bodies included, in run order: what "Suggest tiers" sends to be rated. */
export function ratableSteps(steps: readonly Step[]): Step[] {
  return steps.flatMap((step) => (step.steps?.length ? ratableSteps(step.steps) : isModelStepKind(step.kind) ? [step] : []))
}

export interface TierChange {
  id: string
  title: string
  from?: ModelTier
  to: ModelTier
  why: string
}

/** The suggestions that would change something, against the steps as they are now. */
export function tierChanges(steps: readonly Step[], suggestions: readonly TierSuggestion[]): TierChange[] {
  const byId = new Map(ratableSteps(steps).map((s) => [s.id, s]))
  return suggestions.flatMap((s) => {
    const step = byId.get(s.id)
    if (!step || step.tier === s.tier) return []
    return [{ id: s.id, title: step.title, ...(step.tier ? { from: step.tier } : {}), to: s.tier, why: s.why }]
  })
}

/** Applies the chosen changes, recording the model's reason with each tier. */
export function applyTierChanges(steps: readonly Step[], changes: readonly TierChange[]): Step[] {
  return changes.reduce<Step[]>((acc, change) => setStepTier(acc, change.id, change.to, change.why), [...steps])
}

/** "Most capable", "Balanced"… with a capital, for a select. */
export const tierOptionLabel = (tier: ModelTier): string => TIER_LABELS[tier].charAt(0).toUpperCase() + TIER_LABELS[tier].slice(1)

/** The text of the confirmation shown before applying the recommended tier mapping. */
export function describeTierPreset(preset: RecommendedTierPreset, providers: readonly ProviderView[]): string {
  const lines = MODEL_TIERS.map((tier) => {
    const choice = preset.mapping[tier]
    const name = providers.find((p) => p.id === choice?.providerId)?.name ?? choice?.providerId
    return choice ? `• ${tierOptionLabel(tier)}: ${name} · ${choice.model ?? 'default'}` : `• ${tierOptionLabel(tier)}: left unset (no enabled provider for it)`
  })
  return `${preset.message}\n\n${lines.join('\n')}\n\nThis replaces the current tier mapping. You can change any row afterwards.`
}

/** The text of the confirmation shown before applying the recommended preset. */
export function describePreset(preset: RecommendedPreset, providers: readonly ProviderView[]): string {
  const lines = MODEL_STEP_KINDS.filter((kind) => RECOMMENDED_TIERS[kind]).map((kind) => {
    const choice = preset.mapping[kind]
    const tier = RECOMMENDED_TIERS[kind]
    const name = providers.find((p) => p.id === choice?.providerId)?.name ?? choice?.providerId
    return choice
      ? `• ${KIND_META[kind].label}: ${name} · ${choice.model ?? 'default'} (${tier ? TIER_LABELS[tier] : ''})`
      : `• ${KIND_META[kind].label}: left unset (no enabled provider for it)`
  })
  return `${preset.message}\n\n${lines.join('\n')}\n\nThis replaces the current mapping for these kinds. You can change any row afterwards.`
}

/** The preset merged over the current mapping: kinds the preset sets are replaced, the others (and `custom`) are kept. */
export function mergePreset(current: KindModels | undefined, preset: RecommendedPreset): KindModels {
  return { ...(current ?? {}), ...preset.mapping }
}
