import type { TierSuggestion } from '@shared/api'
import { providerAvailability } from '@shared/provider-usage'
import { currentLevels } from './levels'
import type { Factory, ModelStepKind, ProviderTierModels, ProviderView, SavedPreset, Step } from '@shared/domain'
import { MODEL_TIERS, levelLabel, type ModelLevel, type ModelTier } from '@shared/domain-helpers'
import {
  explainModelSource,
  isModelStepKind,
  loopEscalates,
  RECOMMENDED_TIERS,
  resolveStepModel,
  type ModelResolution,
  type RecommendedTierPreset
} from '@shared/model-strategy'
import { applyPresetTiers, matchingPreset, presetKindTiers, presetName } from '@shared/model-presets'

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
  factory: Pick<Factory, 'steps' | 'providerId' | 'model' | 'modelStrategy'> & Partial<Pick<Factory, 'tierModels'>>
  providerTierModels?: ProviderTierModels | undefined
  autoProviderId?: string | undefined
  defaultProviderId: string | undefined
  providers: readonly ProviderView[]
  /** The levels that exist; a step on one that does not is planned as Auto. Absent = the ones in Settings now. */
  levels?: readonly ModelLevel[] | undefined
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
        ? `${provider.name} is off; this step will fail until you turn it on in Settings → Providers.`
        : undefined
  return { label, ...(problem ? { problem } : {}) }
}

/** What every model step of a factory will use and why: the same resolver the engine runs. */
export function stepModelPlan({ factory, providerTierModels, autoProviderId, defaultProviderId, providers, levels = currentLevels() }: PlanInput): StepModelRow[] {
  const rows: StepModelRow[] = []
  const visit = (steps: readonly Step[], parent?: Step): void => {
    for (const step of steps) {
      if (step.steps?.length && (step.kind === 'loop' || step.kind === 'parallel' || step.kind === 'for-each')) {
        visit(step.steps, step)
        continue
      }
      if (!isModelStepKind(step.kind)) continue
      const resolve = (escalate: boolean): ModelResolution =>
        resolveStepModel({ step, ...(escalate ? { escalate } : {}), factory, providerTierModels, levels, ...(autoProviderId ? { autoProviderId } : {}), defaultProviderId, providers })
      const resolution = resolve(false)
      const { label, problem } = describeResolution(resolution, providers)
      let escalation: StepModelRow['escalation']
      if (parent && loopEscalates(parent) && parent.escalateAfter !== undefined) {
        const escalated = resolve(true)
        const described = describeResolution(escalated, providers)
        escalation = {
          after: parent.escalateAfter,
          label: described.label,
          reason: explainModelSource(escalated.source, levels),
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
        reason: explainModelSource(resolution.source, levels),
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

/** The name of a level as the user wrote it ("Most capable", "Balanced"…), for a select. */
export const tierOptionLabel = (tier: ModelTier, levels: readonly ModelLevel[] = currentLevels()): string => levelLabel(tier, levels)

/** The text of the confirmation shown before applying the recommended tier mapping. */
export function describeTierPreset(preset: RecommendedTierPreset, providers: readonly ProviderView[]): string {
  const lines = MODEL_TIERS.map((tier) => {
    const choice = preset.mapping[tier]
    const name = providers.find((p) => p.id === choice?.providerId)?.name ?? choice?.providerId
    const why = preset.reasons?.[tier]
    return choice ? `• ${tierOptionLabel(tier)}: ${name} · ${choice.model ?? 'default'}${why ? ` (${why})` : ''}` : `• ${tierOptionLabel(tier)}: left unset (no enabled provider for it)`
  })
  return `${preset.message}\n\n${lines.join('\n')}\n\nThis replaces the models chosen now. You can change any row afterwards.`
}

/**
 * The factory with a preset applied (ADR-0051): every model step gets the preset's tier for its kind, the strategy goes
 * back to per step, and a model named for "one model for every step" is dropped. A saved preset made for a provider
 * that still exists and is enabled also sets the factory's provider.
 */
export function applyPresetToFactory(factory: Factory, presetId: string, saved: readonly SavedPreset[] | undefined, providers: readonly ProviderView[]): Factory {
  const kindTiers = presetKindTiers(presetId, saved)
  const name = presetName(presetId, saved)
  const savedPreset = saved?.find((p) => p.id === presetId)
  const providerId = savedPreset?.providerId && providers.some((p) => p.id === savedPreset.providerId && p.enabled) ? savedPreset.providerId : undefined
  const { modelStrategy: _strategy, model: _model, ...rest } = factory
  return { ...rest, ...(providerId ? { providerId } : {}), modelPreset: presetId, steps: applyPresetTiers(factory.steps, kindTiers, name) }
}

export type PresetUse = 'uses' | 'custom' | 'other'

/** Whether a factory already uses a preset, has tiers set by hand (which applying replaces), or uses another preset or one model. */
export function presetUse(factory: Pick<Factory, 'steps' | 'modelPreset' | 'modelStrategy'>, presetId: string, saved: readonly SavedPreset[] | undefined): PresetUse {
  if (factory.modelStrategy === 'single') return 'other'
  const matched = matchingPreset(factory.steps, factory.modelPreset, saved)
  return matched === presetId ? 'uses' : matched === 'custom' ? 'custom' : 'other'
}

/**
 * The factories that follow a saved preset when it is edited: they are on it and their steps still match the version before
 * the edit. A factory whose tiers were set by hand keeps them (it shows as Custom).
 */
export function factoriesFollowing(factories: readonly Factory[], presetId: string, before: readonly SavedPreset[] | undefined): Factory[] {
  return factories.filter((f) => f.archivedAt === undefined && f.modelPreset === presetId && presetUse(f, presetId, before) === 'uses')
}

/** "Most capable Claude CLI · opus; Fast and cheap default": the models a preset names, or undefined when it names none. */
export function describeTierModels(tierModels: SavedPreset['tierModels'], providers: readonly ProviderView[], levels: readonly ModelLevel[] = currentLevels()): string | undefined {
  // Levels in their own order; a row for a level that no longer exists is not shown.
  const parts = levels.map((l) => l.id).flatMap((tier) => {
    const choice = tierModels?.[tier]
    if (!choice?.providerId && !choice?.model) return []
    const found = choice.providerId ? providers.find((p) => p.id === choice.providerId) : undefined
    const state = choice.providerId ? providerAvailability(choice.providerId, providers) : 'available'
    const provider = choice.providerId ? `${found?.name ?? choice.providerId}${state === 'removed' ? ' (deleted)' : state === 'disabled' ? ' (disabled)' : ''}` : undefined
    return [`${tierOptionLabel(tier, levels)}: ${[provider, choice.model].filter(Boolean).join(' · ')}`]
  })
  return parts.length ? parts.join('; ') : undefined
}
