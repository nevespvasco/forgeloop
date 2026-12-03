import type { Factory, KindModels, ModelStepKind, ProviderView, Step } from '@shared/domain'
import { MODEL_STEP_KINDS } from '@shared/domain-helpers'
import {
  explainModelSource,
  isModelStepKind,
  RECOMMENDED_TIERS,
  resolveStepModel,
  TIER_LABELS,
  type ModelResolution,
  type RecommendedPreset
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
}

interface PlanInput {
  factory: Pick<Factory, 'steps' | 'providerId' | 'model' | 'modelStrategy' | 'kindModels'>
  appKindModels: KindModels | undefined
  defaultProviderId: string | undefined
  providers: readonly ProviderView[]
}

/** What every model step of a factory will use and why: the same resolver the engine runs. */
export function stepModelPlan({ factory, appKindModels, defaultProviderId, providers }: PlanInput): StepModelRow[] {
  const rows: StepModelRow[] = []
  const visit = (steps: readonly Step[], parent?: string): void => {
    for (const step of steps) {
      if (step.steps?.length && (step.kind === 'loop' || step.kind === 'parallel')) {
        visit(step.steps, step.title)
        continue
      }
      if (!isModelStepKind(step.kind)) continue
      const resolution = resolveStepModel({ step, factory, appKindModels, defaultProviderId, providers })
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
      rows.push({
        id: step.id,
        title: step.title,
        ...(parent ? { parent } : {}),
        kind: step.kind,
        label,
        reason: explainModelSource(resolution.source),
        notes: resolution.source.notes ?? [],
        ...(problem ? { problem } : {}),
        resolution
      })
    }
  }
  visit(factory.steps)
  return rows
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
