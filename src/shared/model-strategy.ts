/**
 * Model strategy: which provider and model a step uses.
 *
 * Pure and browser-safe. The engine (through the provider registry) and the Setup page both call `resolveStepModel`,
 * so what the UI says a step will use is exactly what a run does. Decision record: docs/adr/0025.
 *
 * Resolution order, most specific first (the first layer that names a provider wins the provider; the model is the first
 * model named at or above that layer, else the provider's default):
 *
 *   step override > run override > factory tier mapping > app tier mapping > factory kind mapping > app kind mapping
 *     > (the kind's usual tier) factory tier mapping > app tier mapping > factory default > app default > first ready provider
 *
 * Tier and kind mappings only apply to model step kinds and only when the factory's strategy is not `single`. The first
 * tier layers apply to steps that have a tier (their own, or `strong` while a loop escalates: ADR-0037); a step without
 * one ("Auto") that no kind mapping covers falls back to the tier its kind usually needs (`RECOMMENDED_TIERS`). A mapping that
 * points at a provider that no longer exists or is disabled is skipped (with a note), so a stale Settings entry never
 * breaks every run; an explicit step or run override that does so still fails the step, as before.
 */
import { MODEL_STEP_KINDS, MODEL_TIERS, type ModelTier, isCommandProvider } from './domain-helpers'
import type { Factory, KindModels, ModelChoice, ModelLayer, ModelSourceInfo, ModelStepKind, ProviderConfig, StepKind, TierModels } from './domain'

export type { ModelTier }

/** The fields of a provider the resolver and the preset look at. */
export type ProviderLike = Pick<ProviderConfig, 'id' | 'name' | 'kind' | 'enabled' | 'defaultModel' | 'models'> &
  Partial<Pick<ProviderConfig, 'command' | 'requiresKey' | 'added'>> & { hasSecret?: boolean }

export interface ModelResolutionInput {
  /** The step's kind, tier and its own override (absent for calls that are not a step, such as the planner). */
  step?: { kind?: StepKind; providerId?: string; model?: string; tier?: ModelTier }
  /** The step runs in a loop pass that escalates: it resolves as `strong`, whatever its own tier. */
  escalate?: boolean
  /** Run-level override chosen when starting the run. */
  override?: ModelChoice
  factory: Pick<Factory, 'providerId' | 'model' | 'modelStrategy' | 'kindModels'> & Partial<Pick<Factory, 'tierModels'>>
  /** App-level mapping (Settings, or the copy frozen on a run). */
  appKindModels?: KindModels
  /** App-level tier mapping (Settings, or the copy frozen on a run). */
  appTierModels?: TierModels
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
  'factory-tier': "this factory's tier mapping",
  'app-tier': 'tier mapping in Settings',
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

const cleanMapping = <K extends string>(keys: readonly K[], mapping: Partial<Record<K, ModelChoice>> | undefined): Partial<Record<K, ModelChoice>> | undefined => {
  if (!mapping) return undefined
  const out: Partial<Record<K, ModelChoice>> = {}
  for (const key of keys) {
    const entry = mapping[key]
    const providerId = clean(entry?.providerId)
    const model = clean(entry?.model)
    if (providerId || model) out[key] = { ...(providerId ? { providerId } : {}), ...(model ? { model } : {}) }
  }
  return Object.keys(out).length ? out : undefined
}

/** Drops empty entries and blank strings, so a mapping can be saved as-is from a form. Returns undefined when nothing is left. */
export function cleanKindModels(mapping: KindModels | undefined): KindModels | undefined {
  return cleanMapping(MODEL_STEP_KINDS, mapping)
}

/** The same for a tier mapping. */
export function cleanTierModels(mapping: TierModels | undefined): TierModels | undefined {
  return cleanMapping(MODEL_TIERS, mapping)
}

interface Layer {
  layer: ModelLayer
  providerId?: string
  model?: string
  /** A fallback tier layer for a step without a tier: its notes only count when the resolution gets this far. */
  fromKind?: boolean
  notes?: string[]
}

/** A loop whose later passes escalate: `escalateAfter` is set and leaves at least one pass to escalate (engine default: 3 passes). */
export function loopEscalates(step: { kind?: StepKind; escalateAfter?: number; maxIterations?: number }): boolean {
  return step.kind === 'loop' && step.escalateAfter !== undefined && step.escalateAfter < (step.maxIterations ?? 3)
}

/** The tier a step resolves with: `strong` while a loop escalates, else its own. Undefined for steps tiers do not apply to. */
export function effectiveTier(step: { kind?: StepKind; tier?: ModelTier } | undefined, escalate?: boolean): ModelTier | undefined {
  if (!isModelStepKind(step?.kind)) return undefined
  return escalate ? 'strong' : step?.tier
}

/** Decides which provider and model a step uses, and why. Never throws: a missing step / run / factory provider is reported by the caller. */
export function resolveStepModel(input: ModelResolutionInput): ModelResolution {
  const { step, override, factory, providers } = input
  const notes: string[] = []
  const mapped = factory.modelStrategy !== 'single' && isModelStepKind(step?.kind)
  const kind = mapped ? (step?.kind as ModelStepKind) : undefined
  const wanted = effectiveTier(step, input.escalate)
  const tier = mapped ? wanted : undefined
  if (wanted && !mapped) notes.push(`The model strategy is Single model, so the ${TIER_LABELS[wanted]} tier is not used.`)

  const mappingLayer = (layer: 'factory-tier' | 'app-tier' | 'factory-kind' | 'app-kind', entry: ModelChoice | undefined, label: string, sink = notes): Layer => {
    const providerId = clean(entry?.providerId)
    const model = clean(entry?.model)
    if (providerId) {
      const provider = providers.find((p) => p.id === providerId)
      const where = layer === 'factory-kind' || layer === 'factory-tier' ? 'this factory' : 'Settings'
      if (!provider) {
        sink.push(`The ${label} mapping in ${where} names provider "${providerId}", which no longer exists, so it was skipped.`)
        return { layer }
      }
      if (!provider.enabled) {
        sink.push(`The ${label} mapping in ${where} uses ${provider.name}, which is disabled, so it was skipped.`)
        return { layer }
      }
    }
    return { layer, providerId, model }
  }
  const kindLayer = (layer: 'factory-kind' | 'app-kind', mapping: KindModels | undefined): Layer =>
    mappingLayer(layer, kind ? mapping?.[kind] : undefined, kind ?? '')
  const tierLayer = (layer: 'factory-tier' | 'app-tier', mapping: TierModels | undefined): Layer =>
    mappingLayer(layer, tier ? mapping?.[tier] : undefined, tier ? `${TIER_LABELS[tier]} tier` : '')
  // "Auto": a step with no tier of its own, once no kind mapping decided, uses the tier its kind usually needs.
  const kindTier = kind && !tier ? RECOMMENDED_TIERS[kind] : undefined
  const fallbackTierLayer = (layer: 'factory-tier' | 'app-tier', mapping: TierModels | undefined): Layer => {
    const deferred: string[] = []
    const built = mappingLayer(layer, kindTier ? mapping?.[kindTier] : undefined, kindTier ? `${TIER_LABELS[kindTier]} tier` : '', deferred)
    return { ...built, fromKind: true, ...(deferred.length ? { notes: deferred } : {}) }
  }

  // A step that names a provider takes that provider's default model unless it names one too (unchanged behaviour).
  const stepProvider = clean(step?.providerId)
  const appDefault = providers.find((p) => p.id === input.defaultProviderId && p.enabled)
  const factoryProvider = clean(factory.providerId)
  const factoryTier = tierLayer('factory-tier', factory.tierModels)
  const appTier = tierLayer('app-tier', input.appTierModels)
  const layers: Layer[] = [
    { layer: 'step', providerId: stepProvider, model: clean(step?.model) },
    { layer: 'run', providerId: clean(override?.providerId), model: clean(override?.model) },
    factoryTier,
    appTier,
    kindLayer('factory-kind', factory.kindModels),
    kindLayer('app-kind', input.appKindModels),
    fallbackTierLayer('factory-tier', factory.tierModels),
    fallbackTierLayer('app-tier', input.appTierModels),
    // The factory's model belongs to the factory's provider; without one it is ignored (as before).
    factoryProvider ? { layer: 'factory', providerId: factoryProvider, model: clean(factory.model) } : { layer: 'factory' },
    { layer: 'app', providerId: appDefault?.id }
  ]

  // A tier with no row at either level falls through to the kind mapping; say so unless an explicit override decides anyway.
  const overridden = !!(stepProvider || clean(step?.model) || clean(override?.providerId) || clean(override?.model))
  if (tier && !overridden && !factoryTier.providerId && !factoryTier.model && !appTier.providerId && !appTier.model) {
    notes.push(
      input.escalate
        ? `The loop escalates to the ${TIER_LABELS.strong} tier, but no model is mapped to it here or in Settings, so the step uses its kind mapping or the default.`
        : `No model is mapped to the ${TIER_LABELS[tier]} tier here or in Settings, so the step uses its kind mapping or the default.`
    )
  }
  let fromKind = false
  const tierInfo = (): Partial<ModelSourceInfo> =>
    tier ? { tier, ...(input.escalate ? { escalated: true } : {}) } : fromKind && kindTier ? { tier: kindTier, tierFromKind: true } : {}

  let model: string | undefined
  let modelLayer: ModelLayer | undefined
  for (const current of layers) {
    if (current.notes) notes.push(...current.notes)
    if (!model && current.model) {
      model = current.model
      modelLayer = current.layer
      if (current.fromKind) fromKind = true
    }
    if (current.providerId) {
      if (current.fromKind) fromKind = true
      const provider = providers.find((p) => p.id === current.providerId)
      const fallback = clean(provider?.defaultModel)
      return {
        providerId: current.providerId,
        ...(model ? { model } : fallback ? { model: fallback } : {}),
        source: { provider: current.layer, model: modelLayer ?? 'provider-default', ...tierInfo(), ...(notes.length ? { notes } : {}) }
      }
    }
  }
  return {
    ...(model ? { model } : {}),
    source: { provider: 'auto', model: modelLayer ?? 'provider-default', ...tierInfo(), ...(notes.length ? { notes } : {}) }
  }
}

const isTierLayer = (layer: ModelLayer | 'provider-default'): boolean => layer === 'factory-tier' || layer === 'app-tier'

/** "plan steps · this factory's kind mapping" style explanation for the UI and the audit trail. */
export function explainModelSource(source: ModelSourceInfo): string {
  const base =
    source.provider === source.model || source.model === 'provider-default'
      ? MODEL_LAYER_LABELS[source.provider]
      : `${MODEL_LAYER_LABELS[source.provider]}; model from ${MODEL_LAYER_LABELS[source.model]}`
  if (!source.tier || !(isTierLayer(source.provider) || isTierLayer(source.model))) return base
  return `${base} (${TIER_LABELS[source.tier]}${source.escalated ? ', escalated by the loop' : source.tierFromKind ? ', usual for this kind' : ''})`
}

/* ------------------------------ recommended ------------------------------ */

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

const TIER_ORDER: readonly ModelTier[] = MODEL_TIERS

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

/** The recommended tier mapping (ADR-0037): the same choice as the kind preset, one row per tier. */
export interface RecommendedTierPreset {
  mapping: TierModels
  providers: { id: string; name: string }[]
  unset: ModelTier[]
  message: string
}

/** A provider the user could actually run: in the list, enabled and, for keyed APIs, with a key stored (when known). */
const ready = (p: ProviderLike): boolean => p.added !== false && p.enabled && !(!isCommandProvider(p) && p.requiresKey !== false && p.hasSecret === false)

/**
 * The recommended mapping: for every step kind the ready provider with the best-fitting model for its tier. Ties go to the app
 * default provider, then a CLI (a subscription), then an API, then list order. One ready provider therefore takes every kind.
 * Only providers the user has added and enabled are considered. Never applied by itself: the UI shows it and the user confirms.
 */
function bestForTier(providers: readonly ProviderLike[], preferredProviderId: string | undefined): (tier: ModelTier) => { provider: ProviderLike; choice: ModelChoice } | undefined {
  const candidates = providers.filter(ready)
  const rank = (p: ProviderLike): number => (p.id === preferredProviderId ? 0 : isCommandProvider(p) ? 1 : 2)
  return (tier) => {
    const best = candidates
      .map((provider) => ({ provider, fit: tierFit(provider, tier) }))
      .sort((a, b) => b.fit.score - a.fit.score || rank(a.provider) - rank(b.provider) || providers.indexOf(a.provider) - providers.indexOf(b.provider))[0]
    return best ? { provider: best.provider, choice: { providerId: best.provider.id, ...(best.fit.model ? { model: best.fit.model } : {}) } } : undefined
  }
}

const presetMessage = (used: readonly ProviderLike[], what: 'step kind' | 'tier'): string => {
  const names = used.map((p) => p.name).join(', ')
  const tail = what === 'step kind' ? ' Custom steps keep the default.' : ''
  return used.length === 0
    ? 'No provider is ready, so nothing was mapped. Turn one on or add one in Settings → Providers.'
    : used.length === 1
      ? `Uses ${names} for every ${what}.${tail}`
      : `Uses ${names}, the best fit for each ${what}.${tail}`
}

export function recommendedKindModels(providers: readonly ProviderLike[], preferredProviderId?: string): RecommendedPreset {
  const best = bestForTier(providers, preferredProviderId)
  const mapping: KindModels = {}
  const unset: ModelStepKind[] = []
  const used: ProviderLike[] = []
  for (const kind of MODEL_STEP_KINDS) {
    const tier = RECOMMENDED_TIERS[kind]
    if (!tier) continue
    const found = best(tier)
    if (!found) {
      unset.push(kind)
      continue
    }
    if (!used.includes(found.provider)) used.push(found.provider)
    mapping[kind] = found.choice
  }
  return { mapping, providers: used.map((p) => ({ id: p.id, name: p.name })), unset, message: presetMessage(used, 'step kind') }
}

/** The recommended tier mapping: for each tier the ready provider with the best-fitting model, ranked like the kind preset. */
export function recommendedTierModels(providers: readonly ProviderLike[], preferredProviderId?: string): RecommendedTierPreset {
  const best = bestForTier(providers, preferredProviderId)
  const mapping: TierModels = {}
  const unset: ModelTier[] = []
  const used: ProviderLike[] = []
  for (const tier of MODEL_TIERS) {
    const found = best(tier)
    if (!found) {
      unset.push(tier)
      continue
    }
    if (!used.includes(found.provider)) used.push(found.provider)
    mapping[tier] = found.choice
  }
  return { mapping, providers: used.map((p) => ({ id: p.id, name: p.name })), unset, message: presetMessage(used, 'tier') }
}
