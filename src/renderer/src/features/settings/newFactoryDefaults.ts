import type { FactoryDefaults } from '@shared/domain'
import { sectionValue, withSection, type DefaultsSection } from '@shared/factory-defaults-helpers'

/**
 * The defaults that have a control in Settings → Runs. `workspace` and `files` have none (a project owns both), so a reset here leaves
 * what is stored for them alone.
 */
const SHOWN: readonly DefaultsSection[] = ['model', 'budget', 'skills']

export const hasShownDefault = (defaults: FactoryDefaults): boolean =>
  SHOWN.some((section) => Object.values(sectionValue(section, defaults)).some((value) => value !== undefined))

export const resetShownDefaults = (defaults: FactoryDefaults): FactoryDefaults =>
  SHOWN.reduce((next, section) => withSection(next, section, {}), defaults)
