/**
 * Model strategy: which provider and model a step uses.
 *
 * Pure and browser-safe. The engine (through the provider registry) and the Design tab both call `resolveStepModel`,
 * so what the UI says a step will use is exactly what a run does. Decision record: docs/adr/0025.
 *
 * Resolution order, most specific first (the first layer that names a provider wins the provider; the model is the first
 * model named at or above that layer, else the provider's default):
 *
 *   step override > run override > factory kind mapping > app kind mapping > factory default > app default > first ready provider
 *
 * Kind mappings only apply to model step kinds and only when the factory's strategy is not `single`. A kind mapping that
 * points at a provider that no longer exists or is disabled is skipped (with a note), so a stale Settings entry never
 * breaks every run; an explicit step or run override that does so still fails the step, as before.
 */
import {
  MODEL_STEP_KINDS,
  type Factory,
  type KindModels,
  type ModelChoice,
  type ModelLayer,
  type ModelSourceInfo,
  type ModelStepKind,
  type ProviderConfig,
  type StepKind
} from './domain'

/** The fields of a provider the resolver and the preset look at. */
export type ProviderLike = Pick<ProviderConfig, 'id' | 'name' | 'kind' | 'enabled' | 'defaultModel' | 'models'> &
  Partial<Pick<ProviderConfig, 'command' | 'requiresKey'>> & { hasSecret?: boolean }

export interface ModelResolutionInput {
  /** The step's kind and its own override (absent for calls that are not a step, such as the planner). */
  step?: { kind?: StepKind; providerId?: string; model?: string }
  /** Run-level override chosen when starting the run. */
  override?: ModelChoice
  factory: Pick<Factory, 'providerId' | 'model' | 'modelStrategy' | 'kindModels'>
  /** App-level mapping (Settings, or the copy frozen on a run). */
  appKindModels?: KindModels
  /** Settings → default provider. */
  defaultProviderId?: string
  providers: readonly ProviderLike[]
}

export interface ModelResolution {
  /** Absent only when `source.provider` is `auto`: the first ready provider is picked at run time. */
  providerId?: string
  /** Absent = the provider's own default (which may itself be empty: the CLI then picks). */
  model?: string
  source: ModelSourceInfo
}

export const MODEL_LAYER_LABELS: Record<ModelLayer | 'provider-default', string> = {
  step: 'step override',
  run: 'run override',
  'factory-kind': "this factory's kind mapping",
  'app-kind': 'kind mapping in Settings',
  factory: 'factory default',
  app: 'app default',
  auto: 'first ready provider',
  'provider-default': "provider's default model"
}

export const isModelStepKind = (kind: StepKind | undefined): kind is ModelStepKind =>
  !!kind && (MODEL_STEP_KINDS as readonly string[]).includes(kind)

const clean = (value: string | undefined): string | undefined => (value && value.trim() ? value.trim() : undefined)

/** Drops empty entries and blank strings, so a mapping can be saved as-is from a form. Returns undefined when nothing is left. */
export function cleanKindModels(mapping: KindModels | undefined): KindModels | undefined {
  if (!mapping) return undefined
  const out: KindModels = {}
  for (const kind of MODEL_STEP_KINDS) {
    const entry = mapping[kind]
    const providerId = clean(entry?.providerId)
    const model = clean(entry?.model)
    if (providerId || model) out[kind] = { ...(providerId ? { providerId } : {}), ...(model ? { model } : {}) }
  }
  return Object.keys(out).length ? out : undefined
}

interface Layer {
  layer: ModelLayer
  providerId?: string
  model?: string
}

/** Decides which provider and model a step uses, and why. Never throws: a missing step / run / factory provider is reported by the caller. */
export function resolveStepModel(input: ModelResolutionInput): ModelResolution {
  const { step, override, factory, providers } = input
  const notes: string[] = []
  const byKind = factory.modelStrategy !== 'single' && isModelStepKind(step?.kind)
  const kind = byKind ? (step?.kind as ModelStepKind) : undefined

  const kindLayer = (layer: 'factory-kind' | 'app-kind', mapping: KindModels | undefined): Layer => {
    const entry = kind ? mapping?.[kind] : undefined
    const providerId = clean(entry?.providerId)
    const model = clean(entry?.model)
    if (providerId) {
      const provider = providers.find((p) => p.id === providerId)
      const where = layer === 'factory-kind' ? 'this factory' : 'Settings'
      if (!provider) {
        notes.push(`The ${kind} mapping in ${where} names provider "${providerId}", which no longer exists, so it was skipped.`)
        return { layer }
      }
      if (!provider.enabled) {
        notes.push(`The ${kind} mapping in ${where} uses ${provider.name}, which is disabled, so it was skipped.`)
        return { layer }
      }
    }
    return { layer, providerId, model }
  }

  // A step that names a provider takes that provider's default model unless it names one too (unchanged behaviour).
  const stepProvider = clean(step?.providerId)
  const appDefault = providers.find((p) => p.id === input.defaultProviderId && p.enabled)
  const factoryProvider = clean(factory.providerId)
  const layers: Layer[] = [
    { layer: 'step', providerId: stepProvider, model: clean(step?.model) },
    { layer: 'run', providerId: clean(override?.providerId), model: clean(override?.model) },
    kindLayer('factory-kind', factory.kindModels),
    kindLayer('app-kind', input.appKindModels),
    // The factory's model belongs to the factory's provider; without one it is ignored (as before).
    factoryProvider ? { layer: 'factory', providerId: factoryProvider, model: clean(factory.model) } : { layer: 'factory' },
    { layer: 'app', providerId: appDefault?.id }
  ]

  let model: string | undefined
  let modelLayer: ModelLayer | undefined
  for (const current of layers) {
    if (!model && current.model) {
      model = current.model
      modelLayer = current.layer
    }
    if (current.providerId) {
      const provider = providers.find((p) => p.id === current.providerId)
      const fallback = clean(provider?.defaultModel)
      return {
        providerId: current.providerId,
        ...(model ? { model } : fallback ? { model: fallback } : {}),
        source: { provider: current.layer, model: modelLayer ?? 'provider-default', ...(notes.length ? { notes } : {}) }
      }
    }
  }
  return {
    ...(model ? { model } : {}),
    source: { provider: 'auto', model: modelLayer ?? 'provider-default', ...(notes.length ? { notes } : {}) }
  }
}

/** "plan steps · this factory's kind mapping" style explanation for the UI and the audit trail. */
export function explainModelSource(source: ModelSourceInfo): string {
  if (source.provider === source.model) return MODEL_LAYER_LABELS[source.provider]
  if (source.model === 'provider-default') return MODEL_LAYER_LABELS[source.provider]
  return `${MODEL_LAYER_LABELS[source.provider]}; model from ${MODEL_LAYER_LABELS[source.model]}`
}

/* ------------------------------ recommended ------------------------------ */

export type ModelTier = 'strong' | 'balanced' | 'fast'

/** Most capable model to plan and review, a balanced coder to write, refine and test, a fast one for docs. `custom` is left alone. */
export const RECOMMENDED_TIERS: Partial<Record<ModelStepKind, ModelTier>> = {
  plan: 'strong',
  review: 'strong',
  generate: 'balanced',
  refine: 'balanced',
  test: 'balanced',
  document: 'fast'
}

export const TIER_LABELS: Record<ModelTier, string> = {
  strong: 'most capable',
  balanced: 'balanced',
  fast: 'fast and cheap'
}

const CLAUDE_FAMILY: Record<ModelTier, string> = { strong: 'opus', balanced: 'sonnet', fast: 'haiku' }
/** Full ids used when an API provider's model list does not name one of the family. */
const CLAUDE_API_IDS: Record<ModelTier, string> = {
  strong: 'claude-opus-5-5',
  balanced: 'claude-sonnet-5-5',
  fast: 'claude-haiku-5-5'
}

const commandName = (command: string | undefined): string => (command ?? '').split(/[\\/]/).pop()?.replace(/\.(exe|cmd)$/i, '') ?? ''

/** The model a provider would use for a tier, or undefined when it has no known model for it. */
export function tierModel(provider: ProviderLike, tier: ModelTier): string | undefined {
  const family = CLAUDE_FAMILY[tier]
  if (provider.kind === 'cli' && commandName(provider.command) === 'claude') return family // the CLI takes aliases
  if (provider.kind === 'anthropic-api') {
    const listed = provider.models.find((m) => m.toLowerCase().includes(`-${family}`) || m.toLowerCase().startsWith(family))
    return listed ?? CLAUDE_API_IDS[tier]
  }
  return undefined
}

export interface RecommendedPreset {
  mapping: KindModels
  /** The provider the preset uses, when one fits. */
  provider?: { id: string; name: string }
  /** Kinds the preset wanted to set but could not, because no enabled provider has a model for that tier. */
  unset: ModelStepKind[]
  /** One sentence for the confirmation dialog. */
  message: string
}

/** A provider the user could actually run: enabled and, for keyed APIs, with a key stored (when known). */
const ready = (p: ProviderLike): boolean => p.enabled && !(p.kind !== 'cli' && p.requiresKey !== false && p.hasSecret === false)

/**
 * The recommended mapping, built only from providers the user has enabled. Prefers the app default provider, then a
 * CLI (a subscription), then an API. Never applied by itself: the UI shows it and the user confirms.
 */
export function recommendedKindModels(providers: readonly ProviderLike[], preferredProviderId?: string): RecommendedPreset {
  const candidates = providers.filter((p) => ready(p) && tierModel(p, 'strong') !== undefined)
  const ordered = [...candidates].sort(
    (a, b) => rank(a) - rank(b) || providers.indexOf(a) - providers.indexOf(b)
  )
  function rank(p: ProviderLike): number {
    if (p.id === preferredProviderId) return 0
    return p.kind === 'cli' ? 1 : 2
  }

  const mapping: KindModels = {}
  const unset: ModelStepKind[] = []
  let used: ProviderLike | undefined
  for (const kind of MODEL_STEP_KINDS) {
    const tier = RECOMMENDED_TIERS[kind]
    if (!tier) continue
    const provider = ordered.find((p) => tierModel(p, tier) !== undefined)
    const model = provider ? tierModel(provider, tier) : undefined
    if (!provider || !model) {
      unset.push(kind)
      continue
    }
    used ??= provider
    mapping[kind] = { providerId: provider.id, model }
  }

  const message = !used
    ? 'The recommended strategy needs a Claude provider (the Claude CLI, or the Claude API with a key). Enable one in Settings → Providers; nothing was mapped.'
    : unset.length
      ? `Uses ${used.name}. No enabled provider has a model for ${unset.join(', ')}, so those keep the default.`
      : `Uses ${used.name}. Custom steps keep the default.`
  return { mapping, ...(used ? { provider: { id: used.id, name: used.name } } : {}), unset, message }
}
