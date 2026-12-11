import { useEffect, useMemo, useState } from 'react'
import type { ScheduleInfo } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonCards } from '@/components/Skeleton'
import { pluralize } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { isProviderUsable, useCatalog } from '@/state/catalog'
import { hasProviderFailure, useDoctor } from '@/state/doctor'
import { useLiveSummaries, useRuns } from '@/state/runs'
import { useNewFactoryActions } from './newFactory'
import { FactoryCard, type LastRun } from './list/FactoryCard'
import { OnboardingCard } from './list/OnboardingCard'
import { useUi } from '@/state/ui'
import './list/list.css'
import { SearchField } from '@nevespvasco/dark-ui-kit'
import { Kbd } from '@/components/Kbd'

/** Undefined until run history has been read: a card must not say "Never run" about a factory whose runs could not be listed. */
function useLastRuns(): Map<string, LastRun> | undefined {
  const finished = useRuns((s) => s.finishedTick)
  const started = useRuns((s) => s.startedTick)
  const live = useLiveSummaries()
  const { data } = useAsync(() => api.runs.list({ limit: 200 }), [finished, started])
  return useMemo(() => {
    if (data === undefined) return undefined
    const byFactory = new Map<string, LastRun>()
    const consider = (factoryId: string, run: LastRun): void => {
      const current = byFactory.get(factoryId)
      if (!current || run.startedAt > current.startedAt) byFactory.set(factoryId, run)
    }
    for (const summary of data ?? []) consider(summary.factoryId, { status: summary.status, startedAt: summary.startedAt })
    for (const run of Object.values(live)) consider(run.factoryId, { status: run.status, startedAt: run.startedAt })
    return byFactory
  }, [data, live])
}

function useSchedules(): Map<string, ScheduleInfo> {
  const factories = useCatalog((s) => s.factories.data)
  const key = factories.map((f) => `${f.id}:${f.updatedAt}`).join('|')
  const { data } = useAsync(() => api.scheduler.list(), [key])
  return useMemo(() => new Map((data ?? []).map((info) => [info.factoryId, info])), [data])
}

export function FactoriesPage() {
  useDocumentTitle('Factories · Forgeloop')
  const { data: all, state, error } = useCatalog((s) => s.factories)
  // Archived factories are reached from Archived in the sidebar (ADR-0044).
  const factories = useMemo(() => all.filter((f) => f.archivedAt === undefined), [all])
  const providers = useCatalog((s) => s.providers)
  const loadFactories = useCatalog((s) => s.loadFactories)
  const actions = useNewFactoryActions()
  const setNewFactoryOpen = useUi((s) => s.setNewFactoryOpen)
  const lastRuns = useLastRuns()
  const schedules = useSchedules()
  const [query, setQuery] = useState('')
  const checks = useDoctor((s) => s.checks)
  const doctorState = useDoctor((s) => s.state)

  // Re-run the setup checks whenever this page is opened (the user may just have added a key).
  useEffect(() => {
    void useDoctor.getState().load()
  }, [])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return factories
    return factories.filter((f) => `${f.name} ${f.description}`.toLowerCase().includes(needle))
  }, [factories, query])

  // The doctor is authoritative; before it answers (or if it fails) fall back to what the catalog already knows.
  const needsProvider =
    doctorState === 'ready' || checks.length > 0
      ? hasProviderFailure(checks)
      : providers.state === 'ready' && !providers.data.some(isProviderUsable)

  return (
    <div className="page">
      <PageHeader
        title="Factories"
        subtitle="Multi-step AI workflows you run against a project folder."
        actions={<Button icon="plus" variant={needsProvider ? 'secondary' : 'primary'} onClick={() => setNewFactoryOpen(true)}>New factory</Button>}
      />
      <div className="page__inner">
        {needsProvider ? <OnboardingCard /> : null}

        {state === 'error' && factories.length === 0 ? (
          <ErrorState title="Could not load factories" message={error ?? 'Unknown error'} onRetry={() => void loadFactories()} />
        ) : state !== 'ready' && factories.length === 0 ? (
          <SkeletonCards label="Loading factories" />
        ) : factories.length === 0 ? (
          <EmptyState icon="layers" title="No factories yet" description="Start from a template, or build your own from scratch.">
            <Button variant={needsProvider ? 'secondary' : 'primary'} icon="grid" onClick={actions.fromTemplate}>Browse templates</Button>
            <Button icon="plus" onClick={() => setNewFactoryOpen(true)}>New factory</Button>
          </EmptyState>
        ) : (
          <>
            <div className="toolbar">
              <SearchField aria-label="Search factories" placeholder="Search factories" value={query} onValueChange={setQuery} hint={<Kbd shortcut="/" />} data-search-input />
              <span className="muted" aria-live="polite">{pluralize(filtered.length, 'factory', 'factories')}</span>
            </div>
            {filtered.length === 0 ? (
              <EmptyState compact icon="search" title="No matching factories" description={`Nothing matches “${query}”.`}>
                <Button onClick={() => setQuery('')}>Clear search</Button>
              </EmptyState>
            ) : (
              <ul className="card-grid factory-grid" aria-label="Factories">
                {filtered.map((factory) => (
                  <FactoryCard key={factory.id} factory={factory} lastRun={lastRuns?.get(factory.id)} runsKnown={lastRuns !== undefined} schedule={schedules.get(factory.id)} />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  )
}
