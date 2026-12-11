import { useEffect, useMemo, useState } from 'react'
import type { Factory } from '@shared/domain'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Select, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { SearchInput } from '@/components/SearchInput'
import { PageHeader } from '@/components/PageHeader'
import { SectionHeading } from '@/components/SectionHeading'
import { SkeletonCards } from '@/components/Skeleton'
import { Tabs, tabPanelProps } from '@/components/Tabs'
import { ResultCount, Toolbar } from '@/components/Toolbar'
import { useDocumentTitle } from '@/lib/hooks'
import { newFactoryInProject } from '@/features/projects/projectActions'
import {
  BOARD_EMPTY,
  BOARD_SORTS,
  BOARD_TABS,
  boardCounts,
  factoryState,
  filterBoard,
  groupBoard,
  type BoardEntry,
  type BoardSort,
  type BoardTab
} from '@/lib/factoryBoard'
import { isProviderUsable, useCatalog } from '@/state/catalog'
import { hasProviderFailure, useDoctor } from '@/state/doctor'
import { useNewFactoryActions } from './newFactory'
import { useUi } from '@/state/ui'
import { useTree } from '@/state/tree'
import { FactoryCard, useLastRunsResult, useSchedulesResult } from './FactoryCard'
import { OnboardingCard } from './OnboardingCard'
import './factories.css'

export function FactoriesPage() {
  useDocumentTitle('Factories · Forgeloop')
  const { data: all, state, error } = useCatalog((s) => s.factories)
  // Archived factories are reached from Archived in the sidebar (ADR-0044).
  const factories = useMemo(() => all.filter((f) => f.archivedAt === undefined), [all])
  const providers = useCatalog((s) => s.providers)
  const projects = useCatalog((s) => s.projects.data)
  const loadFactories = useCatalog((s) => s.loadFactories)
  const actions = useNewFactoryActions()
  const setNewFactoryOpen = useUi((s) => s.setNewFactoryOpen)
  const { runs: lastRuns, error: runsError, reload: reloadRuns } = useLastRunsResult()
  const { schedules, error: schedulesError } = useSchedulesResult()
  const board = useTree((s) => s.board)
  const setBoard = useTree((s) => s.setBoard)
  const [query, setQuery] = useState('')
  const checks = useDoctor((s) => s.checks)
  const doctorState = useDoctor((s) => s.state)

  // Re-run the setup checks whenever this page is opened (the user may just have added a key).
  useEffect(() => {
    void useDoctor.getState().load()
  }, [])

  // A project that was archived or removed since the filter was chosen must not leave the page empty.
  const projectId = board.projectId !== undefined && projects.some((p) => p.id === board.projectId) ? board.projectId : undefined

  const entries = useMemo<BoardEntry<Factory>[]>(
    () => factories.map((factory) => {
      const lastRun = lastRuns?.get(factory.id)
      return { factory, lastRun, state: factoryState(factory, lastRun) }
    }),
    [factories, lastRuns]
  )
  const counts = useMemo(() => boardCounts(entries, { query, projectId }), [entries, query, projectId])
  const shown = useMemo(() => filterBoard(entries, { tab: board.tab, query, projectId, sort: board.sort }), [entries, board.tab, board.sort, query, projectId])
  const groups = useMemo(() => (board.groupByProject ? groupBoard(shown, projects) : null), [board.groupByProject, shown, projects])

  // The doctor is authoritative; before it answers (or if it fails) fall back to what the catalog already knows.
  const needsProvider =
    doctorState === 'ready' || checks.length > 0
      ? hasProviderFailure(checks)
      : providers.state === 'ready' && !providers.data.some(isProviderUsable)

  const tabs = BOARD_TABS.map((t) => ({ id: t.id, label: t.label, badge: counts[t.id] }))
  const renderCard = ({ factory, state: cardState, lastRun }: BoardEntry<Factory>, showProject: boolean) => (
    <FactoryCard
      key={factory.id}
      factory={factory}
      state={cardState}
      lastRun={lastRun}
      runsKnown={lastRuns !== undefined}
      schedule={schedules.get(factory.id)}
      showProject={showProject}
    />
  )
  const filtering = query.trim() !== '' || projectId !== undefined

  return (
    <div className="page">
      <PageHeader
        title="Factories"
        subtitle="Multi-step AI workflows you run against a project folder."
        actions={<Button icon="plus" variant={needsProvider ? 'secondary' : 'primary'} onClick={() => setNewFactoryOpen(true)}>New factory</Button>}
      />
      <div className="page__inner">
        {needsProvider ? <OnboardingCard /> : null}
        {state === 'error' && factories.length > 0 ? (
          <div className="callout callout--warning" role="alert">
            <Icon name="alert" size={16} />
            <div className="callout__body">Could not refresh factories, so this list may be out of date. {error ?? 'Unknown error'}</div>
            <Button size="sm" variant="ghost" icon="refresh" onClick={() => void loadFactories()}>Retry</Button>
          </div>
        ) : null}
        {factories.length > 0 && (runsError || schedulesError) ? (
          <div className="callout callout--warning" role="status">
            <Icon name="alert" size={16} />
            <div className="callout__body">
              {runsError ? `Could not read the run history, so last runs are not shown. ${runsError}` : `Could not read the schedules, so next runs are not shown. ${schedulesError ?? ''}`}
            </div>
            {runsError ? <Button size="sm" variant="ghost" icon="refresh" onClick={reloadRuns}>Retry</Button> : null}
          </div>
        ) : null}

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
            <Tabs label="Factory status" idPrefix="board" tabs={tabs} value={board.tab} onChange={(tab: BoardTab) => setBoard({ tab })} />
            <Toolbar className="board-toolbar" end={<ResultCount count={shown.length} noun="factory" plural="factories" />}>
              <SearchInput aria-label="Search factories" placeholder="Search factories" value={query} onChange={setQuery} hotkey data-search-input />
              {projects.length > 1 ? (
                <Select aria-label="Project" value={projectId ?? ''} onChange={(e) => setBoard({ projectId: e.target.value || undefined })}>
                  <option value="">All projects</option>
                  {[...projects].sort((a, b) => a.name.localeCompare(b.name)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              ) : null}
              <Select aria-label="Sort by" value={board.sort} onChange={(e) => setBoard({ sort: e.target.value as BoardSort })}>
                {BOARD_SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </Select>
              <Switch label="Group by project" checked={board.groupByProject} onChange={(groupByProject) => setBoard({ groupByProject })} />
            </Toolbar>
            <div {...tabPanelProps('board', board.tab)}>
              {shown.length === 0 ? (
                <EmptyState
                  compact
                  icon="search"
                  title={filtering && board.tab === 'all' ? 'No matching factories' : BOARD_EMPTY[board.tab].title}
                  description={filtering ? `Nothing here matches${query.trim() ? ` “${query.trim()}”` : ' the project you chose'}.` : BOARD_EMPTY[board.tab].description}
                >
                  {filtering ? <Button onClick={() => { setQuery(''); setBoard({ projectId: undefined }) }}>Clear filters</Button> : null}
                </EmptyState>
              ) : groups ? (
                groups.map((group) => (
                  <section key={group.key} className="board-group" aria-label={group.name}>
                    <SectionHeading
                      as="h2"
                      size="sub"
                      count={group.entries.length}
                      aside={group.projectId ? (
                        <Button size="sm" variant="ghost" icon="plus" onClick={() => {
                          const project = projects.find((p) => p.id === group.projectId)
                          if (project) void newFactoryInProject(project)
                        }}>New factory here</Button>
                      ) : undefined}
                    >
                      {group.name}
                    </SectionHeading>
                    <ul className="card-grid factory-grid" aria-label={`Factories in ${group.name}`}>{group.entries.map((e) => renderCard(e, false))}</ul>
                  </section>
                ))
              ) : (
                <ul className="card-grid factory-grid" aria-label="Factories">{shown.map((e) => renderCard(e, true))}</ul>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
