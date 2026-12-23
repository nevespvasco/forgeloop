import { useMemo } from 'react'
import type { Factory } from '@shared/domain'
import { modelLevels } from '@shared/domain-helpers'
import { Icon } from '@/components/Icon'
import { describeBlocker, providerProblems, runBlockers } from '@/lib/factoryFlow'
import { navigate, type FactoryTab, type Route } from '@/lib/router'
import { isProviderUsable, useCatalog } from '@/state/catalog'

/** One thing that stands between a factory and a run, and where it is fixed. */
export interface RunNeed {
  id: string
  text: string
  /** The run cannot start. Otherwise it would start and fail. */
  blocks: boolean
  fixes: { label: string; to: Route }[]
}

/**
 * What a run of this factory still needs, in the order to fix it. Every Run button follows this one list, so none is grey for a
 * reason another does not know (ADR-0177).
 */
export function useRunNeeds(factory: Factory | null): RunNeed[] {
  const providers = useCatalog((s) => s.providers.data)
  const settings = useCatalog((s) => s.settings.data)
  return useMemo(() => {
    if (!factory) return []
    const onTab = (tab: FactoryTab): Route => ({ page: 'factory', id: factory.id, tab })
    const toProviders = { label: 'Set up in Settings → Providers', to: { page: 'settings', section: 'providers' } } as const
    const needs: RunNeed[] = []
    if (!factory.task?.trim()) needs.push({ id: 'task', text: 'Write the task.', blocks: true, fixes: [{ label: 'Go to Task', to: onTab('task') }] })
    if (!factory.steps.some((s) => !s.disabled)) {
      needs.push({ id: 'steps', text: factory.steps.length > 0 ? 'Every step is switched off. Turn one on.' : 'Add a step.', blocks: true, fixes: [{ label: 'Go to Steps', to: onTab('steps') }] })
    }
    const blockers = runBlockers(factory, providers, settings)
    const levels = modelLevels(settings?.modelLevels)
    for (const b of blockers) {
      needs.push({
        id: `${b.where}:${b.providerId}:${b.tier ?? ''}`,
        text: describeBlocker(b, providers, levels),
        blocks: true,
        fixes: [
          b.where === 'level'
            ? { label: 'Open Settings → Models', to: { page: 'settings', section: 'models' } }
            : b.where === 'factory'
              ? { label: 'Go to Models', to: onTab('model') }
              : { label: 'Go to Steps', to: onTab('steps') }
        ]
      })
    }
    const problems = providerProblems(factory, providers, settings, isProviderUsable)
    for (const p of problems.notReady) {
      if (blockers.some((b) => b.providerId === p.id)) continue
      needs.push({
        id: p.id,
        text: `${p.name} is not ready: ${p.reason}.`,
        blocks: false,
        fixes: [toProviders, p.factoryDefault ? { label: 'Choose another provider', to: onTab('model') } : { label: 'Change the step', to: onTab('steps') }]
      })
    }
    if (problems.noneReady) needs.push({ id: 'none', text: 'No provider is ready.', blocks: false, fixes: [toProviders] })
    return needs
  }, [factory, providers, settings])
}

/** The list itself, as one slim line that wraps: what is missing, each with a link to the place that fixes it. `tab` is where it is shown, which needs no link to itself. */
export function RunNeeds({ needs, tab }: { needs: readonly RunNeed[]; tab: FactoryTab }) {
  if (needs.length === 0) return null
  const blocked = needs.some((n) => n.blocks)
  return (
    <div role="status" className="run-needs">
      <Icon name="alert" size={14} className="run-needs__icon" />
      <strong>{blocked ? 'Before you can run' : 'A run would fail now'}</strong>
      <ul className="run-needs__list">
        {needs.map((need) => (
          <li key={need.id}>
            <span>{need.text}</span>
            {need.fixes
              .filter((fix) => !(fix.to.page === 'factory' && fix.to.tab === tab))
              .map((fix) => (
                <button key={fix.label} type="button" className="link-button" onClick={() => navigate(fix.to)}>{fix.label}</button>
              ))}
          </li>
        ))}
      </ul>
    </div>
  )
}
