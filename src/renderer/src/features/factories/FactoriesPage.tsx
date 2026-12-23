import { useEffect, useMemo, useState } from 'react'
import { SearchField } from 'aifactory-ui'
import type { Factory } from '@shared/domain'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Select, Switch } from '@/components/Fields'
import { Kbd } from '@/components/Kbd'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonCards } from '@/components/Skeleton'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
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
import { pluralize } from '@/lib/format'
import { useDocumentTitle } from '@/lib/hooks'
import { toggleSelection } from '@/lib/projectTree'
import { navigate } from '@/lib/router'
import { isProviderUsable, useCatalog } from '@/state/catalog'
import { hasProviderFailure, useDoctor } from '@/state/doctor'
import { useTree } from '@/state/tree'
import { archiveFactories, deleteFactories } from './factoryActions'
import { FactoryCard, useLastRuns, useSchedules } from './list/FactoryCard'
import { OnboardingCard } from './list/OnboardingCard'
import { openNewFactory } from './newFactory'
import './list/list.css'

/** What is picked, how many of all, and what can be done with it. Only factories on screen count: a filter never hides one that would be deleted. */
function SelectionBar({ chosen, shown, onAll, onDone }: { chosen: Factory[]; shown: number; onAll(on: boolean): void; onDone(): void }) {
  const [busy, setBusy] = useState(false)
  const act = async (action: (factories: readonly Factory[]) => Promise<string[]>): Promise<void> => {
    setBusy(true)
    try {
      if ((await action(chosen)).length > 0) onDone()
    } finally {
      setBusy(false)
    }
  }
  const none = chosen.length === 0
  const all = chosen.length === shown && shown > 0
  const many = pluralize(chosen.length, 'factory', 'factories')
  return (
    <div className="select-bar" role="toolbar" aria-label="Selected factories">
      <Button variant="danger" size="sm" icon="trash" disabled={none || busy} onClick={() => void act(deleteFactories)}>{none ? 'Delete…' : `Delete ${many}…`}</Button>
      <strong aria-live="polite">{none ? 'Tick the factories to archive or delete' : `${chosen.length} selected`}</strong>
      <span className="spacer" />
      <Button variant="ghost" size="sm" disabled={shown === 0} onClick={() => onAll(!all)}>{all ? 'Select none' : 'Select all'}</Button>
      <Button size="sm" icon="archive" disabled={none || busy} onClick={() => void act(archiveFactories)}>{none ? 'Archive' : `Archive ${many}`}</Button>
      <Button size="sm" onClick={onDone}>Done</Button>
    </div>
  )
}

export function FactoriesPage() {
  useDocumentTitle('Factories · Forgeloop')
  const { data: all, state, error } = useCatalog((s) => s.factories)
  // Archived factories are reached from Archived in the sidebar (ADR-0044).
  const factories = useMemo(() => all.filter((f) => f.archivedAt === undefined), [all])
  const providers = useCatalog((s) => s.providers)
  const projects = useCatalog((s) => s.projects.data)
  const loadFactories = useCatalog((s) => s.loadFactories)
  const lastRuns = useLastRuns()
  const schedules = useSchedules()
  const board = useTree((s) => s.board)
  const setBoard = useTree((s) => s.setBoard)
  const [query, setQuery] = useState('')
  const checks = useDoctor((s) => s.checks)
  const doctorState = useDoctor((s) => s.state)
  // The same selection as the sidebar's (Ctrl/Cmd-click, Shift-click): picking there shows the bar here too.
  const selected = useTree((s) => s.selected)
  const [selecting, setSelecting] = useState(false)

  // Re-run the setup checks whenever this page is opened (the user may just have added a key).
  useEffect(() => {
    void useDoctor.getState().load()
    return () => useTree.getState().clearSelection()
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

  const order = (groups ? groups.flatMap((g) => g.entries) : shown).map((e) => e.factory.id)
  const chosen = shown.filter((e) => selected[e.factory.id]).map((e) => e.factory)
  const picking = selecting || chosen.length > 0
  const toggle = (id: string, shift: boolean): void => {
    const { selected: now, anchor, setSelection } = useTree.getState()
    setSelecting(true)
    setSelection(toggleSelection(new Set(Object.keys(now)), order, id, { shift, ...(anchor !== undefined ? { anchor } : {}) }), id)
  }
  const endSelecting = (): void => {
    setSelecting(false)
    useTree.getState().clearSelection()
  }

  const tabs = BOARD_TABS.map<TabItem<BoardTab>>((t) => ({ id: t.id, label: t.label, badge: counts[t.id], attention: t.id === 'needs-you' }))
  const renderCard = ({ factory, state: cardState, lastRun }: BoardEntry<Factory>, showProject: boolean) => (
    <FactoryCard
      key={factory.id}
      factory={factory}
      state={cardState}
      lastRun={lastRun}
      runsKnown={lastRuns !== undefined}
      schedule={schedules.get(factory.id)}
      showProject={showProject}
      selection={{ active: picking, selected: selected[factory.id] === true, toggle: (shift) => toggle(factory.id, shift) }}
    />
  )
  const filtering = query.trim() !== '' || projectId !== undefined
  const showAll = (): void => {
    setQuery('')
    setBoard({ projectId: undefined, tab: 'all' })
  }
  const newFactory = (
    <Button icon="plus" variant={needsProvider ? 'secondary' : 'primary'} onClick={() => openNewFactory()}>New factory</Button>
  )

  return (
    <div className="page">
      <PageHeader title="Factories" subtitle="A factory is a set of AI steps you can run again and again." actions={factories.length > 0 ? newFactory : undefined} />
      <div className="page__inner">
        {needsProvider ? <OnboardingCard /> : null}

        {state === 'error' && factories.length === 0 ? (
          <ErrorState title="Could not load factories" message={error ?? 'Unknown error'} onRetry={() => void loadFactories()} />
        ) : state !== 'ready' && factories.length === 0 ? (
          <SkeletonCards label="Loading factories" />
        ) : factories.length === 0 ? (
          <EmptyState icon="layers" title="No factories yet" description="Make your first one: describe it, or start from a template.">
            <div className="row">
              <Button icon="grid" onClick={() => navigate({ page: 'templates' })}>Browse templates</Button>
              {newFactory}
            </div>
          </EmptyState>
        ) : (
          <>
            <Tabs label="Factory status" idPrefix="board" tabs={tabs} value={board.tab} onChange={(tab: BoardTab) => setBoard({ tab })} />
            {picking ? (
              <SelectionBar
                chosen={chosen}
                shown={shown.length}
                onAll={(on) => {
                  setSelecting(true)
                  useTree.getState().setSelection(on ? order : [], undefined)
                }}
                onDone={endSelecting}
              />
            ) : null}
            <div className="toolbar board-toolbar">
              <SearchField aria-label="Search factories" placeholder="Search factories" value={query} onValueChange={setQuery} hint={<Kbd shortcut="/" />} data-search-input />
              {projects.length > 1 ? (
                <Select aria-label="Project" value={projectId ?? ''} onChange={(e) => setBoard({ projectId: e.target.value || undefined })}>
                  <option value="">All projects</option>
                  {[...projects].sort((a, b) => a.name.localeCompare(b.name)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              ) : null}
              <Select aria-label="Sort by" value={board.sort} onChange={(e) => setBoard({ sort: e.target.value as BoardSort })}>
                {BOARD_SORTS.map((s) => <option key={s.id} value={s.id}>Sort: {s.label.toLowerCase()}</option>)}
              </Select>
              <Switch label="Group by project" checked={board.groupByProject} onChange={(groupByProject) => setBoard({ groupByProject })} />
              <span className="spacer" />
              <span className={filtering ? 'muted' : 'sr-only'} aria-live="polite">{pluralize(shown.length, 'factory', 'factories')}</span>
              {picking ? null : <Button icon="check" onClick={() => setSelecting(true)}>Select</Button>}
            </div>
            <div {...tabPanelProps('board', board.tab)}>
              {shown.length === 0 ? (
                <EmptyState
                  compact
                  icon="search"
                  title={filtering && board.tab === 'all' ? 'No matching factories' : BOARD_EMPTY[board.tab].title}
                  description={filtering ? `Nothing here matches${query.trim() ? ` “${query.trim()}”` : ' the project you chose'}.` : BOARD_EMPTY[board.tab].description}
                >
                  <Button onClick={showAll}>Show all factories</Button>
                </EmptyState>
              ) : groups ? (
                groups.map((group) => (
                  <section key={group.key} className="board-group" aria-label={group.name}>
                    <header className="board-group__head">
                      <h2 className="board-group__title">{group.name}</h2>
                      <span className="faint">{group.entries.length}</span>
                      <span className="spacer" />
                      {group.projectId ? <Button size="sm" variant="ghost" icon="plus" onClick={() => openNewFactory({ projectId: group.projectId })}>New factory</Button> : null}
                    </header>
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
