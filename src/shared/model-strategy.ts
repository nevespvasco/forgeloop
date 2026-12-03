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
  Partial<Pick<ProviderConfig, 'command' | 'requiresKey' | 'added'>> & { hasSecret?: boolean }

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

const TIER_ORDER: readonly ModelTier[] = ['strong', 'balanced', 'fast']

/**
 * Which tier a model id belongs to, judged by its name alone: `mini`, `lite`, `haiku` and the like are fast; `opus`, `pro`,
 * `ultra`, `max` and reasoning ids such as `o3` are strong; everything else (`sonnet`, `flash`, a plain `gpt-4.1`, a local
 * model) is balanced. The family words OpenAI and Google now use for their tiers are read too (`astra`, `carbon` strong;
 * `terra`, `luna` fast; `sol`, `hydrogen` fall through to balanced). A name heuristic, not a catalogue: it keeps working
 * as vendors rename models, and an id it misreads is still editable in the row.
 */
export function modelTier(model: string): ModelTier {
  const id = model.toLowerCase()
  if (/(^|[^a-z])(mini|nano|lite|haiku|small|tiny|instant|terra|luna)([^a-z]|$)/.test(id)) return 'fast'
  if (/(^|[^a-z])(opus|pro|ultra|large|max|astra|carbon)([^a-z]|$)|(^|[^a-z0-9])o\d/.test(id)) return 'strong'
  return 'balanced'
}

export interface TierFit {
  /** Undefined = let the provider use its own default model. */
  model?: string
  /** 3 = a model of exactly this tier, or no known models (its own default is assumed to suit any tier); 2 or 1 = the closest other tier it has. */
  score: number
}

/**
 * How well a provider serves a tier, from its own models: the Claude CLI takes aliases, the Claude API its known ids, any other
 * provider is judged by its model list (and default model). With no models at all it uses its own default model, which the
 * vendor or the user chose for general work, so it fits every tier equally.
 */
export function tierFit(provider: ProviderLike, tier: ModelTier): TierFit {
  const family = CLAUDE_FAMILY[tier]
  if (provider.kind === 'cli' && commandName(provider.command) === 'claude') return { model: family, score: 3 } // the CLI takes aliases
  if (provider.kind === 'anthropic-api') {
    const listed = provider.models.find((m) => m.toLowerCase().includes(`-${family}`) || m.toLowerCase().startsWith(family))
    return { model: listed ?? CLAUDE_API_IDS[tier], score: 3 }
  }
  const known = [...new Set([...provider.models, provider.defaultModel].filter((m) => m.trim() !== ''))]
  if (known.length === 0) return { score: 3 }
  const want = TIER_ORDER.indexOf(tier)
  let best: { model: string; distance: number } | undefined
  for (const model of known) {
    const distance = Math.abs(TIER_ORDER.indexOf(modelTier(model)) - want)
    if (!best || distance < best.distance) best = { model, distance }
  }
  return { model: best!.model, score: 3 - best!.distance }
}

export interface RecommendedPreset {
  mapping: KindModels
  /** The providers the preset uses, in the order the step kinds first use them. */
  providers: { id: string; name: string }[]
  /** Kinds the preset wanted to set but could not, because no ready provider is available. */
  unset: ModelStepKind[]
  /** One sentence for the confirmation dialog. */
  message: string
}

/** A provider the user could actually run: in the list, enabled and, for keyed APIs, with a key stored (when known). */
const ready = (p: ProviderLike): boolean => p.added !== false && p.enabled && !(p.kind !== 'cli' && p.requiresKey !== false && p.hasSecret === false)

/**
 * The recommended mapping: for every step kind the ready provider with the best-fitting model for its tier. Ties go to the app
 * default provider, then a CLI (a subscription), then an API, then list order. One ready provider therefore takes every kind.
 * Only providers the user has added and enabled are considered. Never applied by itself: the UI shows it and the user confirms.
 */
export function recommendedKindModels(providers: readonly ProviderLike[], preferredProviderId?: string): RecommendedPreset {
  const candidates = providers.filter(ready)
  const rank = (p: ProviderLike): number => (p.id === preferredProviderId ? 0 : p.kind === 'cli' ? 1 : 2)

  const mapping: KindModels = {}
  const unset: ModelStepKind[] = []
  const used: ProviderLike[] = []
  for (const kind of MODEL_STEP_KINDS) {
    const tier = RECOMMENDED_TIERS[kind]
    if (!tier) continue
    const best = candidates
      .map((provider) => ({ provider, fit: tierFit(provider, tier) }))
      .sort((a, b) => b.fit.score - a.fit.score || rank(a.provider) - rank(b.provider) || providers.indexOf(a.provider) - providers.indexOf(b.provider))[0]
    if (!best) {
      unset.push(kind)
      continue
    }
    if (!used.includes(best.provider)) used.push(best.provider)
    mapping[kind] = { providerId: best.provider.id, ...(best.fit.model ? { model: best.fit.model } : {}) }
  }

  const names = used.map((p) => p.name).join(', ')
  const message = used.length === 0
    ? 'No provider is ready, so nothing was mapped. Turn one on or add one in Settings → Providers.'
    : used.length === 1
      ? `Uses ${names} for every step kind. Custom steps keep the default.`
      : `Uses ${names}, the best fit for each step kind. Custom steps keep the default.`
  return { mapping, providers: used.map((p) => ({ id: p.id, name: p.name })), unset, message }
}
