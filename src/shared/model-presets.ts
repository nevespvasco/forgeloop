/**
 * Model presets (ADR-0051): how hard each kind of model step is, chosen in one go.
 *
 * Pure and browser-safe, and it never imports Zod. A preset only sets each step's tier; which model a tier means is the
 * provider's tier table (Settings → Models) or the factory's own tier rows, decided by `resolveStepModel`.
 *
 * A step without a tier ("Auto") resolves with the tier its kind usually needs, which is the Balanced preset. So for every
 * comparison here a step's effective tier is `step.tier ?? PRESET_TIERS.balanced[kind]`.
 */
import { BUILT_IN_PRESETS, MODEL_STEP_KINDS, isLocalLevel, type BuiltInPreset, type ModelTier } from './domain-helpers'
import type { Factory, ModelStepKind, SavedPreset, Step, TierModels } from './domain'

export type KindTiers = Record<ModelStepKind, ModelTier>

/** The tier each kind of model step gets from a built-in preset. */
export const PRESET_TIERS: Record<BuiltInPreset, KindTiers> = {
  // Plan and review still deserve a capable model; everything else is mechanical enough for the cheap one.
  economy: { plan: 'balanced', review: 'balanced', generate: 'fast', refine: 'fast', test: 'fast', document: 'fast', custom: 'fast' },
  balanced: { plan: 'strong', review: 'strong', generate: 'balanced', refine: 'balanced', test: 'balanced', document: 'fast', custom: 'balanced' },
  quality: { plan: 'strong', review: 'strong', generate: 'strong', refine: 'strong', test: 'strong', document: 'balanced', custom: 'strong' }
}

export const PRESET_LABELS: Record<BuiltInPreset, string> = { economy: 'Economy', balanced: 'Balanced', quality: 'Quality' }

export const isBuiltInPreset = (id: string | undefined): id is BuiltInPreset => !!id && (BUILT_IN_PRESETS as readonly string[]).includes(id)

const isModelKind = (kind: string): kind is ModelStepKind => (MODEL_STEP_KINDS as readonly string[]).includes(kind)

type Saved = readonly Pick<SavedPreset, 'id' | 'name' | 'kindTiers'>[] | undefined

/** The tier of every kind for a preset id. A saved preset fills the kinds it left out from Balanced; an unknown id is Balanced. */
export function presetKindTiers(id: string | undefined, saved?: Saved): KindTiers {
  if (isBuiltInPreset(id)) return { ...PRESET_TIERS[id] }
  const found = id ? saved?.find((p) => p.id === id) : undefined
  return { ...PRESET_TIERS.balanced, ...(found?.kindTiers ?? {}) }
}

/** The name shown for a preset id. */
export function presetName(id: string | undefined, saved?: Saved): string {
  if (isBuiltInPreset(id)) return PRESET_LABELS[id]
  return (id ? saved?.find((p) => p.id === id)?.name : undefined) ?? PRESET_LABELS.balanced
}

/**
 * A step that always uses one model (its own `model`) is outside the tiers: its tier would never be read, so a preset
 * neither writes one on it nor counts it when telling which preset the steps match.
 */
export const hasFixedModel = (step: Pick<Step, 'model'>): boolean => !!step.model?.trim()

/** The tier a step resolves with, whether it names one or leaves it to its kind. Undefined for steps that call no model. */
export const effectiveStepTier = (step: Pick<Step, 'kind' | 'tier'>): ModelTier | undefined =>
  isModelKind(step.kind) ? (step.tier ?? PRESET_TIERS.balanced[step.kind]) : undefined

/** The tier a new step of this kind gets under a preset (`undefined` for kinds that call no model). */
export const tierForKind = (kind: Step['kind'], kindTiers: KindTiers): ModelTier | undefined => (isModelKind(kind) ? kindTiers[kind] : undefined)

const withTier = (step: Step, tier: ModelTier, reason: string): Step => ({ ...step, tier, tierReason: reason })

/**
 * The steps with a preset's tiers written on every model step, loop and group bodies included. `onlyUntiered` keeps the
 * tier a step already has (a template's own choice, or one the model proposed) and fills only the others.
 */
export function applyPresetTiers(steps: readonly Step[], kindTiers: KindTiers, presetLabel: string, options: { onlyUntiered?: boolean } = {}): Step[] {
  const reason = `From the ${presetLabel} preset.`
  return steps.map((step) => {
    const body = step.steps ? { ...step, steps: applyPresetTiers(step.steps, kindTiers, presetLabel, options) } : step
    const tier = tierForKind(step.kind, kindTiers)
    if (!tier || step.steps?.length || hasFixedModel(step)) return body
    if (options.onlyUntiered && step.tier) return body
    return withTier(body, tier, reason)
  })
}

/** A freshly created step (and the children of a new loop or group) carrying the preset's tier for its kind. */
export function withPresetTier(step: Step, kindTiers: KindTiers, presetLabel: string): Step {
  return applyPresetTiers([step], kindTiers, presetLabel, { onlyUntiered: true })[0] ?? step
}

export interface PresetChange {
  id: string
  title: string
  /** The loop or group the step sits in. */
  parent?: string
  /** What the step resolves with now (its own tier, or the one its kind usually needs). */
  from: ModelTier
  to: ModelTier
}

/** The steps whose tier a preset would change, for the confirmation shown before it replaces manual edits. */
export function presetTierChanges(steps: readonly Step[], kindTiers: KindTiers, parent?: string): PresetChange[] {
  return steps.flatMap((step) => {
    if (step.steps?.length) return presetTierChanges(step.steps, kindTiers, step.title)
    if (hasFixedModel(step)) return []
    const to = tierForKind(step.kind, kindTiers)
    const from = effectiveStepTier(step)
    return to && from && to !== from ? [{ id: step.id, title: step.title, ...(parent ? { parent } : {}), from, to }] : []
  })
}

function leafTiers(steps: readonly Step[]): { kind: ModelStepKind; tier: ModelTier }[] {
  return steps.flatMap((step) => {
    if (step.steps?.length) return leafTiers(step.steps)
    if (hasFixedModel(step)) return []
    const tier = effectiveStepTier(step)
    return tier && isModelKind(step.kind) ? [{ kind: step.kind, tier }] : []
  })
}

/**
 * Which preset the steps match: the stored one when it fits, else the first built-in or saved preset that does, else
 * `custom`. A factory with no model steps matches its stored preset (or Balanced).
 */
export function matchingPreset(steps: readonly Step[], stored: string | undefined, saved?: Saved): string {
  const leaves = leafTiers(steps)
  const fits = (id: string): boolean => {
    const tiers = presetKindTiers(id, saved)
    return leaves.every((leaf) => tiers[leaf.kind] === leaf.tier)
  }
  const current = stored ?? 'balanced'
  const known = isBuiltInPreset(current) || saved?.some((p) => p.id === current)
  if (known && fits(current)) return current
  for (const id of BUILT_IN_PRESETS) if (fits(id)) return id
  for (const preset of saved ?? []) if (fits(preset.id)) return preset.id
  return 'custom'
}

/** Built-in levels in order; a level the user made ranks after them. */
const TIER_RANK: Record<string, number> = { strong: 0, balanced: 1, fast: 2 }

/**
 * The tier per kind a set of steps uses: the most common one among that kind's steps (a tie goes to the Balanced preset's
 * tier when it is one of them, else the stronger tier). Kinds with no steps take the Balanced preset's tier.
 */
export function deriveKindTiers(steps: readonly Step[]): KindTiers {
  const counts = new Map<ModelStepKind, Map<ModelTier, number>>()
  for (const { kind, tier } of leafTiers(steps)) {
    const byTier = counts.get(kind) ?? new Map<ModelTier, number>()
    byTier.set(tier, (byTier.get(tier) ?? 0) + 1)
    counts.set(kind, byTier)
  }
  const out = { ...PRESET_TIERS.balanced }
  for (const [kind, byTier] of counts) {
    const top = Math.max(...byTier.values())
    const tied = [...byTier].filter(([, n]) => n === top).map(([tier]) => tier)
    out[kind] = tied.includes(PRESET_TIERS.balanced[kind]) ? PRESET_TIERS.balanced[kind] : tied.sort((a, b) => (TIER_RANK[a] ?? 3) - (TIER_RANK[b] ?? 3))[0]!
  }
  return out
}

/**
 * The factory as a run sees it: on a preset that names models, the preset's model per tier replaces the factory's own rows, so
 * editing the preset in Settings changes every factory that follows it. A saved preset carries its own models; a built-in one
 * has them in `builtIn` (Settings → Models, ADR-0060). A factory with no preset follows Balanced. Anything else is returned as it is.
 */
export function withPresetModels<F extends Pick<Factory, 'modelPreset' | 'tierModels'>>(
  factory: F,
  saved: readonly Pick<SavedPreset, 'id' | 'tierModels'>[] | undefined,
  builtIn?: Partial<Record<BuiltInPreset, TierModels>>
): F {
  const id = factory.modelPreset ?? 'balanced'
  const models = isBuiltInPreset(id) ? builtIn?.[id] : saved?.find((p) => p.id === id)?.tierModels
  if (!models || Object.keys(models).length === 0) return factory
  return { ...factory, tierModels: structuredClone(models) }
}

/**
 * The steps without the levels the user made (ADR-0060): those ids live in this machine's Settings, so a step on one goes back
 * to "Auto" (its tier and the reason for it are dropped) before it is exported, committed, saved as a template or imported.
 */
export function stripLocalLevels<T extends { tier?: ModelTier | undefined; tierReason?: string | undefined; steps?: T[] | undefined }>(steps: readonly T[]): T[] {
  return steps.map((step) => {
    const { tier, tierReason, ...rest } = step
    const kept = isLocalLevel(tier) ? {} : { ...(tier !== undefined ? { tier } : {}), ...(tierReason !== undefined ? { tierReason } : {}) }
    return { ...rest, ...kept, ...(step.steps ? { steps: stripLocalLevels(step.steps) } : {}) } as T
  })
}

/** A tier → choice mapping without the rows of the levels the user made; `undefined` when nothing is left. */
export function stripLocalLevelRows<M extends Partial<Record<string, unknown>>>(mapping: M | undefined): M | undefined {
  if (!mapping) return undefined
  const entries = Object.entries(mapping).filter(([tier]) => !isLocalLevel(tier))
  return entries.length > 0 ? (Object.fromEntries(entries) as M) : undefined
}
