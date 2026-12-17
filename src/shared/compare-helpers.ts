/**
 * Comparing a run with another model preset (ADR-0148). Zod-free: the core uses it to build the comparison run's factory, the renderer
 * to name presets. The factory takes the preset's levels per step kind and its models, exactly as if a person had picked the preset.
 */
import type { Factory, SavedPreset, TierModels } from './domain'
import type { BuiltInPreset } from './domain-helpers'
import { applyPresetTiers, isBuiltInPreset, presetKindTiers, presetName, withPresetModels } from './model-presets'

/** Whether a preset with this id exists here: a built-in one or one the user saved. */
export function presetExists(id: string, saved: readonly Pick<SavedPreset, 'id'>[] | undefined): boolean {
  return isBuiltInPreset(id) || (saved ?? []).some((p) => p.id === id)
}

/** The factory with `preset`'s levels on its steps and its models; undefined when the preset does not exist. */
export function factoryWithPreset(
  factory: Factory,
  preset: string,
  saved: readonly SavedPreset[] | undefined,
  builtIn?: Partial<Record<BuiltInPreset, TierModels>>
): Factory | undefined {
  if (!presetExists(preset, saved)) return undefined
  const steps = applyPresetTiers(factory.steps, presetKindTiers(preset, saved), presetName(preset, saved))
  return withPresetModels({ ...factory, modelPreset: preset, steps }, saved, builtIn)
}
