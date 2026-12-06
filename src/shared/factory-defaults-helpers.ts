/**
 * Zod-free helpers for the defaults a new factory starts with (`Settings.factoryDefaults`, ADR-0042).
 *
 * Only choices are defaultable. The safety switches (trust, command access, auto-fix, the user's own skills) are not in
 * `FactoryDefaults`, so nothing here can ever switch one on.
 */
import type { Factory, FactoryDefaults, SavedPreset } from './domain'
import { applyPresetTiers, presetKindTiers, presetName } from './model-presets'

/** The parts of a factory that can be remembered, matching the sections of the Setup page that show a "use as default". */
export type DefaultsSection = 'model' | 'workspace' | 'budget' | 'skills' | 'files'

export const DEFAULTS_SECTION_LABEL: Record<DefaultsSection, string> = {
  model: 'provider and model',
  workspace: 'where a run works',
  budget: 'budget',
  skills: 'skills',
  files: 'file limits'
}

/** What the factory schema fills in when nothing is chosen: a default only replaces a value that still is this. */
const BUILT_IN_MAX_BYTES = 60_000

type Choices = Pick<FactoryDefaults, 'providerId' | 'model' | 'modelStrategy' | 'modelPreset' | 'workspace' | 'budget' | 'skills'> & {
  context?: { exclude?: readonly string[]; maxBytes?: number; includeTree?: boolean }
}

const defined = <T extends object>(value: T): T | undefined => (Object.values(value).some((v) => v !== undefined) ? value : undefined)

/** The remembered shape of one section, with "nothing chosen" normalised to `undefined`, so two values compare equal when they mean the same. */
export function sectionValue(section: DefaultsSection, from: Choices): Record<string, unknown> {
  switch (section) {
    case 'model':
      return { providerId: from.providerId || undefined, model: from.model || undefined, modelStrategy: from.modelStrategy, modelPreset: from.modelPreset }
    case 'workspace': {
      const w = from.workspace
      return { workspace: w && w.mode !== 'folder' ? { mode: w.mode, branchPattern: w.branchPattern || undefined, worktreeRoot: w.worktreeRoot || undefined } : undefined }
    }
    case 'budget': {
      const b = from.budget
      return { budget: b ? defined({ maxCostUsd: b.maxCostUsd, maxTokens: b.maxTokens }) : undefined }
    }
    case 'skills':
      return { skills: from.skills && from.skills.length > 0 ? [...from.skills] : undefined }
    case 'files': {
      const c = from.context
      return {
        context: c
          ? defined({
              exclude: c.exclude && c.exclude.length > 0 ? [...c.exclude] : undefined,
              maxBytes: c.maxBytes !== undefined && c.maxBytes !== BUILT_IN_MAX_BYTES ? c.maxBytes : undefined,
              includeTree: c.includeTree === false ? false : undefined
            })
          : undefined
      }
    }
  }
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Whether the factory's own choices for a section are what is remembered for new factories. */
export const matchesDefaults = (factory: Factory, defaults: FactoryDefaults | undefined, section: DefaultsSection): boolean =>
  same(sectionValue(section, factory), sectionValue(section, defaults ?? {}))

/** Remembers one section from `from` (a factory or the Settings form), keeping every other section as it was. */
export function withSection(defaults: FactoryDefaults | undefined, section: DefaultsSection, from: Choices): FactoryDefaults {
  const next: Record<string, unknown> = { ...(defaults ?? {}) }
  for (const key of Object.keys(sectionValue(section, {}))) delete next[key]
  for (const [key, value] of Object.entries(sectionValue(section, from))) if (value !== undefined) next[key] = value
  return next as FactoryDefaults
}

export const hasAnyDefault = (defaults: FactoryDefaults | undefined): boolean =>
  (['model', 'workspace', 'budget', 'skills', 'files'] as const).some((s) => Object.values(sectionValue(s, defaults ?? {})).some((v) => v !== undefined))

/**
 * A new factory with the remembered choices filled in. Whatever the factory already chose (a template's context, a
 * model picked on it) wins: a default only fills what is still unset. The model preset also writes its tier on every
 * model step that has none, so the steps of a new factory start where the preset says (ADR-0051).
 */
export function applyFactoryDefaults(factory: Factory, defaults: FactoryDefaults | undefined, savedPresets?: readonly SavedPreset[]): Factory {
  const preset = factory.modelPreset ?? defaults?.modelPreset
  if (!defaults && !preset) return factory
  const next: Factory = { ...factory }
  if (preset) {
    next.modelPreset = preset
    next.steps = applyPresetTiers(factory.steps, presetKindTiers(preset, savedPresets), presetName(preset, savedPresets), { onlyUntiered: true })
  }
  if (!defaults) return next
  if (!factory.providerId && !factory.model) {
    if (defaults.providerId) next.providerId = defaults.providerId
    if (defaults.model) next.model = defaults.model
  }
  if (!factory.modelStrategy && defaults.modelStrategy) next.modelStrategy = defaults.modelStrategy
  if (!factory.workspace && defaults.workspace && defaults.workspace.mode !== 'folder') next.workspace = { ...defaults.workspace }
  if (!factory.budget && defaults.budget && defined({ ...defaults.budget })) next.budget = { ...defaults.budget }
  if (!(factory.skills && factory.skills.length > 0) && defaults.skills && defaults.skills.length > 0) next.skills = [...defaults.skills]
  const c = defaults.context
  if (c) {
    const context = { ...factory.context }
    if (context.exclude.length === 0 && c.exclude && c.exclude.length > 0) context.exclude = [...c.exclude]
    if (context.maxBytes === BUILT_IN_MAX_BYTES && c.maxBytes !== undefined) context.maxBytes = c.maxBytes
    if (context.includeTree && c.includeTree === false) context.includeTree = false
    next.context = context
  }
  return next
}
