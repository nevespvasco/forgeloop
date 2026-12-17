/**
 * Model strategy: which provider and model a step uses.
 *
 * Pure and browser-safe. The engine (through the provider registry) and the Setup page both call `resolveStepModel`,
 * so what the UI says a step will use is exactly what a run does. Decision records: docs/adr/0025, 0037, 0051.
 *
 * Provider, most specific first: step override > run override > this factory's tier row > the factory's provider > the app
 * default provider > the first ready provider.
 * Model, the first that applies: step > run > this factory's tier row > the chosen provider's model for the tier (Settings →
 * Models, else a model of exactly that tier from its own list) > the factory's model (only when the provider is the factory's)
 * > the provider's default.
 *
 * Tiers apply to model step kinds when the factory's strategy is not `single`. A step without a tier of its own ("Auto")
 * uses the tier its kind usually needs (`RECOMMENDED_TIERS`); a loop that escalates resolves as `strong`. A factory tier row
 * that points at a provider that no longer exists or is disabled is skipped (with a note), so a stale entry never breaks a
 * run; an explicit step or run override that does so still fails the step, as before.
 */
import { withRole } from './roles-helpers'
import { BUILT_IN_TIERS, MODEL_STEP_KINDS, isBuiltInTier, isCommandProvider, levelLabel, type BuiltInTier, type ModelLevel, type ModelTier } from './domain-helpers'
import { PRESET_TIERS } from './model-presets'
import type { Factory, ModelChoice, ModelLayer, ModelSourceInfo, ModelStepKind, ProviderConfig, ProviderTierModels, StepKind, TierModels } from './domain'

export type { ModelTier }

/** The fields of a provider the resolver and the preset look at. */
export type ProviderLike = Pick<ProviderConfig, 'id' | 'name' | 'kind' | 'enabled' | 'defaultModel' | 'models'> &
  Partial<Pick<ProviderConfig, 'command' | 'requiresKey' | 'added' | 'baseUrl' | 'pricing'>> & { hasSecret?: boolean }

export interface ModelResolutionInput {
  /** The step's kind, tier and its own override (absent for calls that are not a step, such as the planner). */
  step?: { kind?: StepKind; providerId?: string; model?: string; tier?: ModelTier; roleId?: string }
  /** The step runs in a loop pass that escalates: it resolves as `strong`, whatever its own tier. */
  escalate?: boolean
  /** Run-level override chosen when starting the run. */
  override?: ModelChoice
  factory: Pick<Factory, 'providerId' | 'model' | 'modelStrategy'> & Partial<Pick<Factory, 'tierModels' | 'roles'>>
  /** Every provider's model per tier (Settings, or the copy frozen on a run). */
  providerTierModels?: ProviderTierModels
  /**
   * The levels that exist (Settings, or the copy frozen on a run). A step whose tier is not among them resolves as "Auto", with a
   * note, so a deleted level never breaks a run. Absent = every tier is accepted as it is.
   */
  levels?: readonly ModelLevel[]
  /** The provider to use when nothing names one: the first ready provider. Absent = the caller picks at run time. */
  autoProviderId?: string
  /** Settings → default provider. */
  defaultProviderId?: string
  providers: readonly ProviderLike[]
}

export interface ModelResolution {
  /** Absent only when `source.provider` is `auto` and no ready provider was given: the caller picks one at run time. */
  providerId?: string
  /** Absent = the provider's own default (which may itself be empty: the CLI then picks). */
  model?: string
  source: ModelSourceInfo
}

export const MODEL_LAYER_LABELS: Record<ModelLayer | 'provider-tier' | 'tier-suggested' | 'provider-default', string> = {
  step: 'step override',
  run: 'run override',
  'factory-tier': "this factory's tier row",
  factory: 'factory default',
  app: 'app default',
  auto: 'first ready provider',
  'provider-tier': "the provider's model for this tier (Settings → Models)",
  'tier-suggested': 'a model that suits this tier',
  'provider-default': "provider's default model"
}

/** Label for a layer, tolerating names an earlier version stored in a run's history (`factory-kind`, `app-kind`, `app-tier`). */
const layerLabel = (layer: string): string => (MODEL_LAYER_LABELS as Record<string, string>)[layer] ?? 'a mapping from an earlier version'

export const isModelStepKind = (kind: StepKind | undefined): kind is ModelStepKind =>
  !!kind && (MODEL_STEP_KINDS as readonly string[]).includes(kind)

const clean = (value: string | undefined): string | undefined => (value && value.trim() ? value.trim() : undefined)

/** Drops empty entries and blank strings, so a mapping can be saved as-is from a form. Returns undefined when nothing is left. */
export function cleanTierModels(mapping: TierModels | undefined): TierModels | undefined {
  if (!mapping) return undefined
  const out: TierModels = {}
  for (const tier of Object.keys(mapping)) {
    const entry = mapping[tier]
    const providerId = clean(entry?.providerId)
    const model = clean(entry?.model)
    if (providerId || model) out[tier] = { ...(providerId ? { providerId } : {}), ...(model ? { model } : {}) }
  }
  return Object.keys(out).length ? out : undefined
}

interface Layer {
  layer: ModelLayer
  providerId?: string
  model?: string
  /** The model of this layer only counts when no tier decides: the factory's own model gives way to the tier's model. */
  modelWhenNoTier?: boolean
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

/**
 * The model a provider uses for a tier: the row in Settings → Models, else a model of exactly that tier from the provider's
 * own list (or the Claude alias). Undefined when neither exists, so the provider's default model is used.
 */
export function providerTierModel(
  provider: ProviderLike | undefined,
  tier: ModelTier,
  tables: ProviderTierModels | undefined
): { model: string; from: 'provider-tier' | 'tier-suggested' } | undefined {
  if (!provider) return undefined
  const row = clean(tables?.[provider.id]?.[tier])
  if (row) return { model: row, from: 'provider-tier' }
  const fit = tierFit(provider, tier)
  return fit.score === 3 && fit.model ? { model: fit.model, from: 'tier-suggested' } : undefined
}

/** Decides which provider and model a step uses, and why. Never throws: a missing step / run / factory provider is reported by the caller. */
export function resolveStepModel(input: ModelResolutionInput): ModelResolution {
  const { override, factory, providers } = input
  // A step's role fills the tier, provider and model it left unset (ADR-0146); a run's steps already carry them, and applying again changes nothing.
  const step = input.step && factory.roles?.length ? withRole(input.step, factory.roles) : input.step
  const notes: string[] = []
  const mapped = factory.modelStrategy !== 'single' && isModelStepKind(step?.kind)
  const wantedRaw = effectiveTier(step, input.escalate)
  // A level that was deleted (or came from another machine) no longer decides anything: the step goes back to "Auto".
  const unknownLevel = !!wantedRaw && !!input.levels && !input.levels.some((l) => l.id === wantedRaw)
  const wanted = unknownLevel ? undefined : wantedRaw
  const nameOf = (tier: string): string => levelLabel(tier, input.levels).toLowerCase()
  if (unknownLevel && mapped) notes.push(`This step's level "${wantedRaw}" no longer exists, so it uses the level its kind usually needs.`)
  if (wanted && !mapped) notes.push(`The model strategy is Single model, so the ${nameOf(wanted)} tier is not used.`)
  // "Auto": a step with no tier of its own uses the tier its kind usually needs.
  const ownTier = mapped ? wanted : undefined
  const kindTier = mapped && !ownTier ? RECOMMENDED_TIERS[step?.kind as ModelStepKind] : undefined
  const tier = ownTier ?? kindTier

  const stepProvider = clean(step?.providerId)
  const runProvider = clean(override?.providerId)
  const overridden = !!(stepProvider || clean(step?.model) || runProvider || clean(override?.model))

  // The factory's tier row: skipped, with a note, when its provider is gone or disabled.
  let factoryTier: Layer = { layer: 'factory-tier' }
  const row = tier ? factory.tierModels?.[tier] : undefined
  const rowProviderId = clean(row?.providerId)
  if (tier && rowProviderId) {
    const provider = providers.find((p) => p.id === rowProviderId)
    if (!provider) notes.push(`The ${nameOf(tier)} tier row of this factory names provider "${rowProviderId}", which no longer exists, so it was skipped.`)
    else if (!provider.enabled) notes.push(`The ${nameOf(tier)} tier row of this factory uses ${provider.name}, which is disabled, so it was skipped.`)
    else factoryTier = { layer: 'factory-tier', providerId: rowProviderId, model: clean(row?.model) }
  } else if (tier && clean(row?.model)) {
    factoryTier = { layer: 'factory-tier', model: clean(row?.model) }
  }

  const appDefault = providers.find((p) => p.id === input.defaultProviderId && p.enabled)
  const factoryProvider = clean(factory.providerId)
  const layers: Layer[] = [
    { layer: 'step', providerId: stepProvider, model: clean(step?.model) },
    { layer: 'run', providerId: runProvider, model: clean(override?.model) },
    factoryTier,
    // The factory's model belongs to the factory's provider; without one it is ignored (as before).
    factoryProvider ? { layer: 'factory', providerId: factoryProvider, model: clean(factory.model), modelWhenNoTier: true } : { layer: 'factory' },
    { layer: 'app', providerId: appDefault?.id },
    { layer: 'auto', providerId: clean(input.autoProviderId) }
  ]

  const tierInfo = (): Partial<ModelSourceInfo> =>
    ownTier ? { tier: ownTier, ...(input.escalate ? { escalated: true } : {}) } : kindTier ? { tier: kindTier, tierFromKind: true } : {}

  let model: string | undefined
  let modelLayer: ModelSourceInfo['model'] | undefined
  for (const current of layers) {
    if (!model && current.model && !(current.modelWhenNoTier && tier)) {
      model = current.model
      modelLayer = current.layer
    }
    if (!current.providerId) continue
    const provider = providers.find((p) => p.id === current.providerId)
    if (!model && tier) {
      const found = providerTierModel(provider, tier, input.providerTierModels)
      if (found) {
        model = found.model
        modelLayer = found.from
      } else if (current.layer === 'factory' && current.model) {
        model = current.model
        modelLayer = 'factory'
      } else if (!overridden && provider) {
        notes.push(`No model is set for the ${nameOf(tier)} tier of ${provider.name} (Settings → Models), so it uses its default model.`)
      }
    }
    const fallback = clean(provider?.defaultModel)
    return {
      providerId: current.providerId,
      ...(model ? { model } : fallback ? { model: fallback } : {}),
      source: { provider: current.layer, model: modelLayer ?? 'provider-default', ...tierInfo(), ...(notes.length ? { notes } : {}) }
    }
  }
  return {
    ...(model ? { model } : {}),
    source: { provider: 'auto', model: modelLayer ?? 'provider-default', ...tierInfo(), ...(notes.length ? { notes } : {}) }
  }
}

const tierDecided = (source: ModelSourceInfo): boolean =>
  [source.provider, source.model].some((layer) => layer === 'factory-tier' || layer === 'provider-tier' || layer === 'tier-suggested')

/** "this factory's tier row; model from the provider's model for this tier" style explanation for the UI and the audit trail. */
export function explainModelSource(source: ModelSourceInfo, levels?: readonly ModelLevel[]): string {
  const base =
    source.provider === source.model || source.model === 'provider-default'
      ? layerLabel(source.provider)
      : `${layerLabel(source.provider)}; model from ${layerLabel(source.model)}`
  if (!source.tier || !tierDecided(source)) return base
  return `${base} (${levelLabel(source.tier, levels).toLowerCase()}${source.escalated ? ', escalated by the loop' : source.tierFromKind ? ', usual for this kind' : ''})`
}

/* ------------------------------ recommended ------------------------------ */

/** The Balanced preset: most capable to plan and review, balanced to write, refine and test, fast for docs (ADR-0051). */
export const RECOMMENDED_TIERS: Record<ModelStepKind, ModelTier> = PRESET_TIERS.balanced

export const TIER_LABELS: Record<BuiltInTier, string> = {
  strong: 'most capable',
  balanced: 'balanced',
  fast: 'fast and cheap'
}

const CLAUDE_FAMILY: Record<BuiltInTier, string> = { strong: 'opus', balanced: 'sonnet', fast: 'haiku' }
/** Full ids used when an API provider's model list does not name one of the family. */
const CLAUDE_API_IDS: Record<BuiltInTier, string> = {
  strong: 'claude-opus-5-5',
  balanced: 'claude-sonnet-5-5',
  fast: 'claude-haiku-5-5'
}

const commandName = (command: string | undefined): string => (command ?? '').split(/[\\/]/).pop()?.replace(/\.(exe|cmd)$/i, '') ?? ''

const TIER_ORDER: readonly string[] = BUILT_IN_TIERS

/**
 * Which tier a model id belongs to, judged by its name alone: `mini`, `lite`, `haiku` and the like are fast; `opus`, `pro`,
 * `ultra`, `max` and reasoning ids such as `o3` are strong; everything else (`sonnet`, `flash`, a plain `gpt-4.1`, a local
 * model) is balanced. The family words OpenAI and Google now use for their tiers are read too (`astra`, `carbon` strong;
 * `terra`, `luna` fast; `sol`, `hydrogen` fall through to balanced). A name heuristic, not a catalogue: it keeps working
 * as vendors rename models, and an id it misreads is still editable in the row.
 */
export function modelTier(model: string): BuiltInTier {
  const id = model.toLowerCase()
  if (/(^|[^a-z])(mini|nano|lite|haiku|small|tiny|instant|terra|luna)([^a-z]|$)/.test(id)) return 'fast'
  if (/(^|[^a-z])(opus|pro|ultra|large|max|astra|carbon)([^a-z]|$)|(^|[^a-z0-9])o\d/.test(id)) return 'strong'
  return 'balanced'
}

export interface TierFit {
  /** Undefined = let the provider use its own default model. */
  model?: string
  /** 3 = a model of exactly this tier; 2 or 1 = the closest other tier it has, or 2 for a provider that lists no model (its own default is assumed to suit any tier, but is not known to); 0 = a level the user made. */
  score: number
}

/**
 * The size in billions of parameters a model id states (`qwen3:8b`, `llama3.1:70b`, `gemma-2-9b-it`, `mixtral:8x7b` = 56), or
 * undefined. Used only to rank the models of one provider against each other when their names carry no tier word (ADR-0063).
 */
export function modelSize(model: string): number | undefined {
  const id = model.toLowerCase()
  const experts = /(?:^|[^a-z0-9.])(\d+)x(\d+(?:\.\d+)?)b(?![a-z])/.exec(id)
  if (experts) return Number(experts[1]) * Number(experts[2])
  const plain = /(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)b(?![a-z])/.exec(id)
  return plain ? Number(plain[1]) : undefined
}

/**
 * How well a provider serves a tier, from its own models: the Claude CLI takes aliases, the Claude API its known ids, any other
 * provider is judged by its model list (and default model). A list whose names say nothing about tiers but whose sizes differ
 * (`8b`, `32b`, `70b`) is ranked by size: the largest is the most capable, the smallest the fast one. A provider with no models
 * at all uses its own default model, which fits every tier but is not known to fit any, so it scores 2.
 */
export function tierFit(provider: ProviderLike, tier: ModelTier): TierFit {
  // A level the user made has no known fit: its model is the provider's table row, or the provider's default.
  if (!isBuiltInTier(tier)) return { score: 0 }
  const family = CLAUDE_FAMILY[tier]
  if (provider.kind === 'cli' && commandName(provider.command) === 'claude') return { model: family, score: 3 } // the CLI takes aliases
  if (provider.kind === 'anthropic-api') {
    const listed = provider.models.find((m) => m.toLowerCase().includes(`-${family}`) || m.toLowerCase().startsWith(family))
    return { model: listed ?? CLAUDE_API_IDS[tier], score: 3 }
  }
  const known = [...new Set([...provider.models, provider.defaultModel].filter((m) => m.trim() !== ''))]
  if (known.length === 0) return { score: 2 }
  // Names with a tier word keep it. The rest are ranked by size when at least two of them state one.
  const sized = known.filter((m) => modelTier(m) === 'balanced' && modelSize(m) !== undefined).sort((a, b) => modelSize(a)! - modelSize(b)!)
  const bySize = new Map<string, BuiltInTier>()
  if (sized.length >= 2 && new Set(sized.map(modelSize)).size >= 2) {
    sized.forEach((m, i) => bySize.set(m, i === 0 ? 'fast' : i === sized.length - 1 ? 'strong' : 'balanced'))
  }
  const tierOf = (m: string): BuiltInTier => bySize.get(m) ?? modelTier(m)
  const want = TIER_ORDER.indexOf(tier)
  const scored = known.map((model, order) => ({ model, order, distance: Math.abs(TIER_ORDER.indexOf(tierOf(model)) - want) }))
  const closest = Math.min(...scored.map((c) => c.distance))
  const ties = scored.filter((c) => c.distance === closest)
  // Several models of the tier (e.g. three "balanced" ones): the largest for strong, the smallest for fast, else the first listed.
  const size = (m: string): number => modelSize(m) ?? -1
  const smallFirst = (m: string): number => modelSize(m) ?? Number.MAX_SAFE_INTEGER
  const best = tier === 'strong' ? [...ties].sort((a, b) => size(b.model) - size(a.model) || a.order - b.order)[0]!
    : tier === 'fast' ? [...ties].sort((a, b) => smallFirst(a.model) - smallFirst(b.model) || a.order - b.order)[0]!
    : ties[0]!
  return { model: best.model, score: 3 - best.distance }
}

/** The recommended tier mapping (ADR-0037, ADR-0063): one row per tier. */
export interface RecommendedTierPreset {
  mapping: TierModels
  providers: { id: string; name: string }[]
  unset: ModelTier[]
  message: string
  /** Why each level got its provider, in a few words (shown in the preview). */
  reasons: Partial<Record<ModelTier, string>>
}

/** A provider the user could actually run: in the list, enabled and, for keyed APIs, with a key stored (when known). */
export const isReadyProvider = (p: ProviderLike): boolean => p.added !== false && p.enabled && !(!isCommandProvider(p) && p.requiresKey !== false && p.hasSecret === false)

/** A model that runs on this machine and costs nothing per token: an OpenAI-compatible server on localhost, or one priced at zero. */
export function isLocalProvider(p: ProviderLike): boolean {
  if (p.kind !== 'openai-compatible') return false
  const free = p.pricing?.['*']
  if (free && free.inputPerMTok === 0 && free.outputPerMTok === 0) return true
  if (!p.baseUrl) return false
  try {
    const host = new URL(p.baseUrl).hostname
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1' || host.endsWith('.localhost')
  } catch {
    return false
  }
}

/** Between providers that fit equally, the most capable level goes to a hosted one and the fast and cheap level to a free local one. */
const suitability = (p: ProviderLike, tier: BuiltInTier): number => {
  const local = isLocalProvider(p)
  return tier === 'strong' ? (local ? 0 : 1) : tier === 'fast' ? (local ? 1 : 0) : 0
}

/** Whether `a` sorts before `b`, comparing number by number. */
const lexLess = (a: readonly number[], b: readonly number[]): boolean => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! < b[i]!
  return false
}

interface Offer {
  provider: ProviderLike
  fit: TierFit
  suit: number
}

/**
 * The provider and model for each built-in level, chosen together (ADR-0063). Every ready provider offers its best model per
 * level (`tierFit`); all combinations are compared by, in order: the total fit (so spreading never costs quality), how well each
 * level suits hosted or local, the number of different providers (the spread), the most capable level on the app default
 * provider, then default, CLI, API and list order. Providers that fit equally are therefore shared out instead of one taking
 * every level. Only providers the user has added and enabled are considered. Never applied by itself: the UI shows the mapping
 * and the user confirms.
 */
function bestAssignment(providers: readonly ProviderLike[], preferredProviderId: string | undefined): { offers: Partial<Record<BuiltInTier, Offer>>; candidates: readonly ProviderLike[]; fitsAsWell: Partial<Record<BuiltInTier, ProviderLike[]>> } {
  const candidates = providers.filter(isReadyProvider)
  const rank = (p: ProviderLike): number => (p.id === preferredProviderId ? 0 : isCommandProvider(p) ? 1 : 2)
  const offersFor = (tier: BuiltInTier): Offer[] => candidates.map((provider) => ({ provider, fit: tierFit(provider, tier), suit: suitability(provider, tier) }))
  const perTier = BUILT_IN_TIERS.map(offersFor)
  if (candidates.length === 0) return { offers: {}, candidates, fitsAsWell: {} }

  let best: { combo: Offer[]; key: number[] } | undefined
  const pick = (level: number, combo: Offer[]): void => {
    if (level === BUILT_IN_TIERS.length) {
      const key = [
        -combo.reduce((n, o) => n + o.fit.score, 0),
        -combo.reduce((n, o) => n + o.suit, 0),
        -new Set(combo.map((o) => o.provider.id)).size,
        combo[0]!.provider.id === preferredProviderId ? 0 : 1,
        ...combo.map((o) => rank(o.provider)),
        ...combo.map((o) => providers.indexOf(o.provider))
      ]
      if (!best || lexLess(key, best.key)) best = { combo, key }
      return
    }
    for (const offer of perTier[level]!) pick(level + 1, [...combo, offer])
  }
  pick(0, [])

  const offers: Partial<Record<BuiltInTier, Offer>> = {}
  const fitsAsWell: Partial<Record<BuiltInTier, ProviderLike[]>> = {}
  BUILT_IN_TIERS.forEach((tier, i) => {
    const chosen = best!.combo[i]!
    offers[tier] = chosen
    fitsAsWell[tier] = perTier[i]!.filter((o) => o.provider.id !== chosen.provider.id && o.fit.score === chosen.fit.score).map((o) => o.provider)
  })
  return { offers, candidates, fitsAsWell }
}

const presetMessage = (used: readonly ProviderLike[], what: 'tier'): string => {
  const names = used.map((p) => p.name).join(', ')
  return used.length === 0
    ? 'No provider is ready, so nothing was mapped. Turn one on or add one in Settings → Providers.'
    : used.length === 1
      ? `Uses ${names} for every ${what}.`
      : `Spreads the ${what}s over ${names}, the best fit for each.`
}

/** The recommended tier mapping: for each built-in tier the ready provider with the best-fitting model, spread over equals (ADR-0063). */
export function recommendedTierModels(providers: readonly ProviderLike[], preferredProviderId?: string): RecommendedTierPreset {
  const { offers, candidates, fitsAsWell } = bestAssignment(providers, preferredProviderId)
  const mapping: TierModels = {}
  const unset: ModelTier[] = []
  const used: ProviderLike[] = []
  const reasons: Partial<Record<ModelTier, string>> = {}
  for (const tier of BUILT_IN_TIERS) {
    const offer = offers[tier]
    if (!offer) {
      unset.push(tier)
      continue
    }
    if (!used.includes(offer.provider)) used.push(offer.provider)
    mapping[tier] = { providerId: offer.provider.id, ...(offer.fit.model ? { model: offer.fit.model } : {}) }
    const parts: string[] = [offer.fit.model ? (offer.fit.score === 3 ? 'a model of this level' : 'closest model it has') : 'its own default model']
    if (isLocalProvider(offer.provider)) parts.push('free, runs here')
    const equal = fitsAsWell[tier] ?? []
    if (candidates.length > 1 && equal.length > 0) parts.push(`fits as well as ${equal.map((p) => p.name).join(', ')}`)
    reasons[tier] = parts.join('; ')
  }
  return { mapping, providers: used.map((p) => ({ id: p.id, name: p.name })), unset, message: presetMessage(used, 'tier'), reasons }
}

/** The first provider a run could use: added, enabled and, for keyed APIs, with a key stored (when known). */
export const firstReadyProvider = (providers: readonly ProviderLike[]): ProviderLike | undefined => providers.find(isReadyProvider)
