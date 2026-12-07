/** Pure logic of the levels editor (ADR-0060): names, what is stored, who relies on a level, what deleting one changes. */
import type { Factory, ModelLevel, SavedPreset, Settings, Step } from '@shared/domain'
import { BUILT_IN_LEVELS, BUILT_IN_PRESETS, MAX_LEVEL_LABEL_CHARS, MAX_MODEL_LEVELS, isBuiltInTier, LOCAL_LEVEL_PREFIX, modelLevels } from '@shared/domain-helpers'
import { PRESET_TIERS } from '@shared/model-presets'

/** The name problem, if any: empty, too long, or already used by another level. */
export function levelNameProblem(label: string, taken: readonly string[]): string | undefined {
  const trimmed = label.trim()
  if (trimmed === '') return 'Give the level a name.'
  if (trimmed.length > MAX_LEVEL_LABEL_CHARS) return `Use at most ${MAX_LEVEL_LABEL_CHARS} characters.`
  if (taken.some((t) => t.trim().toLowerCase() === trimmed.toLowerCase())) return 'A level with this name already exists.'
  return undefined
}

/** A fresh id for a level the user makes: local to this machine, so it never leaves it in an export. */
export const newLevelId = (): string => `${LOCAL_LEVEL_PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

/**
 * What is stored for a list of levels: the levels the user made, and the built-in ones only where they were renamed or
 * redescribed. `undefined` (nothing stored) when it is all as shipped.
 */
export function toStoredLevels(levels: readonly ModelLevel[]): ModelLevel[] | undefined {
  const stored = levels.filter((l) => {
    if (!isBuiltInTier(l.id)) return true
    const base = BUILT_IN_LEVELS[l.id]
    return l.label !== base.label || (l.description ?? base.description) !== base.description
  })
  return stored.length > 0 ? stored.slice(0, MAX_MODEL_LEVELS) : undefined
}

const stepsUsing = (steps: readonly Step[], level: string): number =>
  steps.reduce((n, step) => n + (step.tier === level ? 1 : 0) + (step.steps ? stepsUsing(step.steps, level) : 0), 0)

export interface LevelUsage {
  /** Saved presets that give a kind of step this level, or a model for it. */
  presets: number
  /** Factories with at least one step on this level. */
  factories: number
}

/** Who relies on a level: shown before it is deleted. */
export function levelUsage(level: string, settings: Pick<Settings, 'savedPresets' | 'builtInPresetModels'>, factories: readonly Pick<Factory, 'steps' | 'archivedAt'>[]): LevelUsage {
  const presets = (settings.savedPresets ?? []).filter((p) => Object.values(p.kindTiers).includes(level) || !!p.tierModels?.[level]).length
  const builtIn = BUILT_IN_PRESETS.filter((id) => !!settings.builtInPresetModels?.[id]?.[level]).length
  return { presets: presets + builtIn, factories: factories.filter((f) => f.archivedAt === undefined && stepsUsing(f.steps, level) > 0).length }
}

/**
 * The settings without a level the user made: its rows go from the provider tables and from every preset, and a preset's kind
 * of step that used it goes back to the Balanced preset's level. Steps on it stay as they are and run as Automatic.
 */
export function withoutLevel(settings: Pick<Settings, 'modelLevels' | 'providerTierModels' | 'savedPresets' | 'builtInPresetModels'>, level: string): Partial<Settings> {
  const dropRow = <T extends Record<string, unknown>>(row: T | undefined): T | undefined => {
    if (!row || !(level in row)) return row
    const { [level]: _gone, ...rest } = row
    return Object.keys(rest).length > 0 ? (rest as unknown as T) : undefined
  }
  const levels = toStoredLevels(modelLevels(settings.modelLevels).filter((l) => l.id !== level))
  const tables = settings.providerTierModels
    ? Object.fromEntries(Object.entries(settings.providerTierModels).flatMap(([provider, table]) => {
        const next = dropRow(table)
        return next ? [[provider, next]] : []
      }))
    : undefined
  const savedPresets = settings.savedPresets?.map((p): SavedPreset => {
    const kindTiers = Object.fromEntries(Object.entries(p.kindTiers).map(([kind, tier]) => [kind, tier === level ? PRESET_TIERS.balanced[kind as keyof typeof PRESET_TIERS.balanced] : tier])) as SavedPreset['kindTiers']
    const { tierModels: _models, ...rest } = p
    const tierModels = dropRow(p.tierModels)
    return { ...rest, kindTiers, ...(tierModels ? { tierModels } : {}) }
  })
  const builtIn = settings.builtInPresetModels
    ? Object.fromEntries(Object.entries(settings.builtInPresetModels).flatMap(([id, models]) => {
        const next = dropRow(models)
        return next ? [[id, next]] : []
      }))
    : undefined
  return {
    modelLevels: levels,
    providerTierModels: tables && Object.keys(tables).length > 0 ? tables : undefined,
    savedPresets: savedPresets && savedPresets.length > 0 ? savedPresets : undefined,
    builtInPresetModels: builtIn && Object.keys(builtIn).length > 0 ? builtIn : undefined
  }
}

