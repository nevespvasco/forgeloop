import { useEffect, useMemo, useState } from 'react'
import type { Factory, RunStatus, ScheduleInfo } from '@shared/domain'
import { api } from '@/api'
import { Button, IconButton } from '@/components/Button'
import { StatusPill } from '@/components/Badge'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { SearchInput } from '@/components/SearchInput'
import { Link } from '@/components/Link'
import { Menu } from '@/components/Menu'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonCards } from '@/components/Skeleton'
import { formatRelative, pluralize } from '@/lib/format'
import { describeSchedule } from '@/lib/schedule'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { countAllSteps } from '@/lib/steps'
import { isProviderUsable, providerLabel, useCatalog } from '@/state/catalog'
import { hasProviderFailure, useDoctor } from '@/state/doctor'
import { useLiveSummaries, useRuns } from '@/state/runs'
import { archiveFactory, cleanUpRuns, deleteFactory, duplicateFactory, exportFactory, renameFactory, togglePin } from './factoryActions'
import { useSaveAsTemplate } from '@/features/templates/useSaveAsTemplate'
import { useNewFactoryActions } from './newFactory'
import { useUi } from '@/state/ui'
import { useTree } from '@/state/tree'
import './factories.css'
import { Card } from '@/components/Card'

interface LastRun {
  status: RunStatus
  startedAt: number
}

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

/** First-run banner: nothing can run yet, and the setup checklist says exactly why. */
function OnboardingCard() {
  return (
    <section className="onboarding" aria-labelledby="onboarding-title">
      <span className="onboarding__icon"><Icon name="key" size={18} /></span>
      <div className="onboarding__text">
        <h2 id="onboarding-title">Finish setting up</h2>
        <p>
          Factories need an AI service to run, and none is ready yet. Paste an API key for Claude, or use the <code>claude</code> command
          if it is installed on this computer. The setup checklist shows what is missing and how to fix it.
        </p>
      </div>
      <div className="onboarding__actions">
        <Button variant="primary" onClick={() => navigate({ page: 'settings', section: 'providers' })}>Add an API key</Button>
        <Button onClick={() => navigate({ page: 'settings', section: 'setup' })}>Setup checklist</Button>
      </div>
    </section>
  )
}

function useSchedules(): Map<string, ScheduleInfo> {
  const factories = useCatalog((s) => s.factories.data)
  const key = factories.map((f) => `${f.id}:${f.updatedAt}`).join('|')
  const { data } = useAsync(() => api.scheduler.list(), [key])
  return useMemo(() => new Map((data ?? []).map((info) => [info.factoryId, info])), [data])
}

function FactoryCard({ factory, lastRun, runsKnown, schedule }: { factory: Factory; lastRun: LastRun | undefined; runsKnown: boolean; schedule: ScheduleInfo | undefined }) {
  const providers = useCatalog((s) => s.providers.data)
  const schedulerOn = useCatalog((s) => s.settings.data?.schedulerEnabled ?? true)
  const stepCount = countAllSteps(factory.steps)
  const saveTemplate = useSaveAsTemplate()
  return (
    <Card as="li" className="factory-card">
      {saveTemplate.dialog}
      <div className="factory-card__head">
        <h3 className="factory-card__title">
          <Link
            to={{ page: 'factory', id: factory.id, tab: 'task' }}
            className="factory-card__link"
            data-nav-item
          >
            {factory.pinned ? <Icon name="pin" size={13} aria-label="Pinned" /> : null}
            <span className="truncate">{factory.name}</span>
          </Link>
        </h3>
        <div className="factory-card__actions">
          <IconButton
            icon="pin"
            size="sm"
            label={factory.pinned ? 'Unpin' : 'Pin to top'}
            active={factory.pinned}
            onClick={() => void togglePin(factory)}
          />
          <Menu
            iconOnly
            size="sm"
            align="end"
            label={`Actions for ${factory.name}`}
            items={[
              { id: 'design', label: 'Edit steps', icon: 'edit', onSelect: () => navigate({ page: 'factory', id: factory.id, tab: 'steps' }) },
              { id: 'rename', label: 'Rename…', icon: 'edit', onSelect: () => void renameFactory(factory) },
              { id: 'duplicate', label: 'Duplicate', icon: 'copy', onSelect: () => void duplicateFactory(factory.id) },
              { id: 'copy', label: 'Copy to project…', icon: 'folder', onSelect: () => useTree.getState().setCopying(factory.id) },
              { id: 'template', label: 'Save as template…', icon: 'grid', onSelect: () => saveTemplate.start(factory) },
              { id: 'export', label: 'Export to file…', icon: 'download', onSelect: () => void exportFactory(factory.id) },
              { id: 'runs', label: 'Clean up runs…', icon: 'history', onSelect: () => cleanUpRuns({ factoryId: factory.id }) },
              { id: 'archive', label: 'Archive', icon: 'archive', separated: true, onSelect: () => void archiveFactory(factory, true) },
              { id: 'delete', label: 'Delete…', icon: 'trash', danger: true, separated: true, onSelect: () => void deleteFactory(factory) }
            ]}
          />
        </div>
      </div>
      <p className="factory-card__description">{factory.description || <span className="faint">No description</span>}</p>
      <div className="factory-card__meta">
        <span className="factory-card__facts">
          <span className="truncate">{providerLabel(providers, factory.providerId)}</span>
          <span aria-hidden="true">·</span>
          <span>{pluralize(stepCount, 'step')}</span>
          {factory.schedule?.enabled ? (
            <>
              <span aria-hidden="true">·</span>
              <span
                className={`factory-card__schedule${schedulerOn ? '' : ' is-paused'}`}
                title={`${describeSchedule(factory.schedule)}${schedulerOn ? '' : ' (paused: scheduled runs are off in Settings)'}${schedule?.nextRunAt ? `. Next run ${new Date(schedule.nextRunAt).toLocaleString()}` : ''}`}
              >
                <Icon name="clock" size={12} />
                <span className="sr-only">Scheduled: </span>
                {describeSchedule(factory.schedule)}
              </span>
            </>
          ) : null}
        </span>
        {lastRun ? (
          <span className="factory-card__last">
            <StatusPill status={lastRun.status} />
            <time className="faint" dateTime={new Date(lastRun.startedAt).toISOString()}>{formatRelative(lastRun.startedAt)}</time>
          </span>
        ) : runsKnown ? (
          <span className="factory-card__last faint">Never run</span>
        ) : null}
      </div>
    </Card>
  )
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
              <SearchInput aria-label="Search factories" placeholder="Search factories" value={query} onChange={setQuery} hotkey data-search-input />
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
