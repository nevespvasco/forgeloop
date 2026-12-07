import type { Factory } from '@shared/domain'
import { modelLevels } from '@shared/domain-helpers'
import { useCatalog } from '@/state/catalog'
import { describeBlocker, runBlockers } from './factoryFlow'

/**
 * Refuses an attended run of a factory that would call a deleted or disabled provider (its own, a step's, or the one its preset
 * gives a level), with what to change. Every place that starts a run from the UI calls this first.
 */
export function assertProvidersAvailable(factory: Factory): void {
  const { providers, settings } = useCatalog.getState()
  const blockers = runBlockers(factory, providers.data, settings.data)
  if (blockers.length === 0) return
  const levels = modelLevels(settings.data?.modelLevels)
  throw new Error(blockers.map((b) => describeBlocker(b, providers.data, levels)).join(' '))
}
