/**
 * Where a provider is used, and which of a factory's choices name a provider that is gone or switched off.
 *
 * Pure and browser-safe (no Zod). The Providers page uses `providerUsage` to say what deleting a provider affects; the
 * Task tab, the Work inbox and Settings use `providerBlockers` and `unavailableTierRows` so a choice that names a deleted or
 * disabled provider is shown, and an attended run waits until another provider is chosen.
 */
import { BUILT_IN_PRESETS, MODEL_STEP_KINDS, type ModelLevel } from './domain-helpers'
import type { Factory, ModelStepKind, ProviderTierModels, SavedPreset, Settings, Step, TierModels } from './domain'
import { hasFixedModel, PRESET_LABELS } from './model-presets'
import { loopEscalates, RECOMMENDED_TIERS, type ProviderLike } from './model-strategy'
import { plannedProviders } from './spend'

export type ProviderAvailability = 'available' | 'removed' | 'disabled'

type Listed = Pick<ProviderLike, 'id' | 'enabled'> & { added?: boolean | undefined }

/**
 * `removed`: deleted, or a shipped one taken off the list (which also switches it off); `disabled`: switched off. Like the
 * engine, only `enabled` decides whether a listed provider can run.
 */
export function providerAvailability(id: string, providers: readonly Listed[]): ProviderAvailability {
  const provider = providers.find((p) => p.id === id)
  if (!provider) return 'removed'
  if (provider.enabled) return 'available'
  return provider.added === false ? 'removed' : 'disabled'
}

export interface UnavailableRow {
  tier: string
  providerId: string
  reason: Exclude<ProviderAvailability, 'available'>
}

/** The rows of a level → provider mapping (a preset's models) that name a provider that is gone or off. */
export function unavailableTierRows(tierModels: TierModels | undefined, providers: readonly Listed[], levels?: readonly ModelLevel[]): UnavailableRow[] {
  if (!tierModels) return []
  return Object.entries(tierModels).flatMap(([tier, choice]) => {
    if (!choice?.providerId) return []
    // A row of a level that no longer exists is never read, so it stands in nobody's way.
    if (levels && !levels.some((l) => l.id === tier)) return []
    const reason = providerAvailability(choice.providerId, providers)
    return reason === 'available' ? [] : [{ tier, providerId: choice.providerId, reason }]
  })
}

export interface ProviderBlocker {
  providerId: string
  reason: Exclude<ProviderAvailability, 'available'>
  /** `factory`: the factory's own provider; `step`: a step names it; `level`: the preset's model for a level names it. */
  where: 'factory' | 'step' | 'level'
  /** For `level`: which level. */
  tier?: string
}

const isModelKind = (kind: Step['kind']): kind is ModelStepKind => (MODEL_STEP_KINDS as readonly string[]).includes(kind)

/** The levels a run of these steps can reach through the factory's tier rows: steps that name no provider and no fixed model. */
function levelsInUse(steps: readonly Step[], levels: readonly ModelLevel[] | undefined, escalating = false): Set<string> {
  const used = new Set<string>()
  for (const step of steps) {
    if (step.disabled) continue
    if (step.steps?.length) {
      for (const tier of levelsInUse(step.steps, levels, escalating || loopEscalates(step))) used.add(tier)
      continue
    }
    if (!isModelKind(step.kind) || step.providerId || hasFixedModel(step)) continue
    const own = step.tier && (!levels || levels.some((l) => l.id === step.tier)) ? step.tier : undefined
    used.add(own ?? RECOMMENDED_TIERS[step.kind])
    if (escalating) used.add('strong')
  }
  return used
}

/**
 * What stops an attended run of this factory: a provider it would call that is deleted or disabled. `factory` is the factory as
 * a run sees it (with its preset's models, `withPresetModels`). A preset row naming a gone provider counts too: the engine
 * would skip it and quietly use another provider, which is exactly what the user should decide instead.
 */
export function providerBlockers(
  factory: Pick<Factory, 'steps' | 'providerId' | 'model' | 'modelStrategy'> & Partial<Pick<Factory, 'tierModels'>>,
  providers: readonly ProviderLike[],
  options: { levels?: readonly ModelLevel[]; defaultProviderId?: string | undefined; providerTierModels?: ProviderTierModels | undefined } = {}
): ProviderBlocker[] {
  const out: ProviderBlocker[] = []
  const seen = new Set<string>()
  const add = (blocker: ProviderBlocker): void => {
    const key = `${blocker.where}:${blocker.providerId}:${blocker.tier ?? ''}`
    if (!seen.has(key)) (seen.add(key), out.push(blocker))
  }
  const planned = plannedProviders({
    factory,
    providers,
    ...(options.levels ? { levels: options.levels } : {}),
    ...(options.defaultProviderId ? { defaultProviderId: options.defaultProviderId } : {}),
    ...(options.providerTierModels ? { providerTierModels: options.providerTierModels } : {})
  })
  for (const id of planned.providerIds) {
    const reason = providerAvailability(id, providers)
    if (reason !== 'available') add({ providerId: id, reason, where: id === factory.providerId ? 'factory' : 'step' })
  }
  if (factory.modelStrategy !== 'single') {
    const reachable = levelsInUse(factory.steps, options.levels)
    for (const row of unavailableTierRows(factory.tierModels, providers, options.levels))
      if (reachable.has(row.tier)) add({ providerId: row.providerId, reason: row.reason, where: 'level', tier: row.tier })
  }
  return out
}

const stepsName = (steps: readonly Step[], id: string): boolean => steps.some((s) => s.providerId === id || (s.steps ? stepsName(s.steps, id) : false))
const rowsName = (rows: TierModels | undefined, id: string): boolean => Object.values(rows ?? {}).some((choice) => choice?.providerId === id)

export interface ProviderUsage {
  appDefault: boolean
  newFactoryDefault: boolean
  /** Presets (by name) that give a level this provider. */
  presets: string[]
  /** Factories (by name, archived ones left out) whose own provider, own level rows or a step name it. */
  factories: string[]
}

/** Everything that names a provider: shown before it is deleted, so the user knows what will need another provider. */
export function providerUsage(
  id: string,
  settings: Partial<Pick<Settings, 'defaultProviderId' | 'factoryDefaults' | 'builtInPresetModels'>> & { savedPresets?: readonly Pick<SavedPreset, 'name' | 'tierModels'>[] | undefined },
  factories: readonly Pick<Factory, 'name' | 'providerId' | 'tierModels' | 'steps' | 'archivedAt'>[]
): ProviderUsage {
  return {
    appDefault: settings.defaultProviderId === id,
    newFactoryDefault: settings.factoryDefaults?.providerId === id,
    presets: [
      ...BUILT_IN_PRESETS.filter((p) => rowsName(settings.builtInPresetModels?.[p], id)).map((p) => PRESET_LABELS[p]),
      ...(settings.savedPresets ?? []).filter((p) => rowsName(p.tierModels, id)).map((p) => p.name)
    ],
    factories: factories
      .filter((f) => f.archivedAt === undefined && (f.providerId === id || rowsName(f.tierModels, id) || stepsName(f.steps, id)))
      .map((f) => f.name)
  }
}

const listNames = (names: readonly string[], max = 5): string =>
  names.length <= max ? names.join(', ') : `${names.slice(0, max).join(', ')} and ${names.length - max} more`

/**
 * The lines a delete confirmation shows: what names the provider and what happens to it. Empty when nothing uses it.
 * Nothing is rewritten: each place keeps naming the provider, shows it as unavailable and asks for another before it runs.
 */
export function deleteImpactLines(usage: ProviderUsage): string[] {
  const lines: string[] = []
  if (usage.appDefault) lines.push('• It is the app’s default provider: no default is set afterwards.')
  if (usage.newFactoryDefault) lines.push('• New factories start with it: they start with the app default instead.')
  if (usage.presets.length > 0) lines.push(`• Presets that give it a level: ${listNames(usage.presets)}.`)
  if (usage.factories.length > 0) lines.push(`• Factories that use it: ${listNames(usage.factories)}.`)
  if (usage.presets.length > 0 || usage.factories.length > 0) {
    lines.push('These show it as unavailable, and a run or a save asks you to choose another provider first.')
  }
  return lines
}
