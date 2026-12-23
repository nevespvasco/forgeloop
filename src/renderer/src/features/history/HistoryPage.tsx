import { Fragment, useEffect, useMemo, useState } from 'react'
import { SearchField } from 'aifactory-ui'
import type { RunStatus, RunSummary } from '@shared/domain'
import { workItemLabel } from '@shared/work'
import { api } from '@/api'
import { StatusIcon, statusLabel } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Checkbox } from '@/components/Checkbox'
import { CostLabel } from '@/components/CostLabel'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Select } from '@/components/Fields'
import { Kbd } from '@/components/Kbd'
import { Link } from '@/components/Link'
import { PageHeader } from '@/components/PageHeader'
import { Row, Rows, RowsHeading } from '@/components/Rows'
import { SkeletonBlock } from '@/components/Skeleton'
import { RunConsole } from '@/features/runs/RunConsole'
import { RunState } from '@/features/runs/RunState'
import { taskTitle } from '@/features/runs/runView'
import { errorMessage } from '@/lib/errors'
import { followUpsLabel } from '@/lib/followUps'
import { formatDuration, formatRelative, pluralize } from '@/lib/format'
import { highlightSegments } from '@/lib/highlight'
import { useAsync, useDebounced, useDocumentTitle } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { isActiveStatus } from '@/lib/runReducer'
import { triggerBadge } from '@/lib/runs'
import { useBusy } from '@/lib/useBusy'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { useLiveSummaries, useRuns } from '@/state/runs'
import { toast } from '@/state/toasts'
import { useTree } from '@/state/tree'
import { CompareRunsDialog } from './CompareRunsDialog'
import { filterHits, groupByDay, isFiltered, NO_FILTERS, type HistoryFilters } from './historyFilters'
import { useHistoryView } from './historyView'
import { RunBoard } from './RunBoard'
import { SavedViewsMenu } from './SavedViewsMenu'
import { SEARCH_LIMIT, useRunSearch } from './useRunSearch'
import { ViewSwitch } from './ViewSwitch'
import './history.css'

const STATUSES: RunStatus[] = ['running', 'awaiting-approval', 'succeeded', 'failed', 'cancelled']
const LIST_LIMIT = 200

/** Every run: a list to search and tidy, a board by state, and each run on the whole page (ADR-0177). */
export function HistoryPage({ runId, step, board }: { runId?: string; step?: string; board?: boolean }) {
  useDocumentTitle('History · Forgeloop')
  if (runId) return <div className="page"><RunConsole key={runId} runId={runId} origin="history" focusPath={step} /></div>
  if (board) return <RunBoard />
  return <RunHistory />
}

/** The quiet text of a run: where it came from, in words. */
function facts(row: RunSummary, project: string | undefined): string {
  return [row.factoryName, project, triggerBadge(row.trigger)?.label, row.origin ? workItemLabel(row.origin.ref) : undefined, row.openFollowUps ? followUpsLabel(row.openFollowUps) : undefined, row.archivedAt ? 'Archived' : undefined].filter(Boolean).join(' · ')
}

function RunHistory() {
  const factories = useCatalog((s) => s.factories.data)
  const projects = useCatalog((s) => s.projects.data)
  const { filters, selecting, selected } = useHistoryView()
  const setFilters = (next: HistoryFilters): void => useHistoryView.setState({ filters: next })
  const change = (patch: Partial<HistoryFilters>): void => setFilters({ ...filters, ...patch })
  const setSelected = (next: ReadonlySet<string>): void => useHistoryView.setState({ selected: next })
  const { query, status, factoryId, projectId, archived } = filters
  const [comparing, setComparing] = useState<readonly [string, string]>()
  const scope = useTree((s) => s.historyScope)
  const setScope = useTree((s) => s.setHistoryScope)
  useEffect(() => {
    // Arrived from "Clean up runs…" or a factory's past runs: open already narrowed to it.
    if (!scope) return
    useHistoryView.setState({
      filters: { ...NO_FILTERS, projectId: scope.projectId ?? '', factoryId: scope.factoryId ?? '', archived: scope.archivedOnly ? 'only' : 'hide' },
      selecting: scope.select === true,
      selected: new Set()
    })
    setScope(null)
  }, [scope, setScope])

  const debounced = useDebounced(query, 250)
  const search = useRunSearch(query)
  const finished = useRuns((s) => s.finishedTick)
  const started = useRuns((s) => s.startedTick)
  const live = useLiveSummaries()
  // From two characters the full-text search takes over; a single character still filters the list by name.
  const listQuery = search.active ? '' : debounced
  const { data, error, loading, reload } = useAsync(
    () =>
      api.runs.list({
        query: listQuery || undefined,
        status: status || undefined,
        factoryId: factoryId || undefined,
        projectId: projectId || undefined,
        archived,
        limit: LIST_LIMIT
      }),
    [listQuery, status, factoryId, projectId, archived, finished, started]
  )
  const rows = useMemo<RunSummary[]>(
    () =>
      (data ?? []).map((row) => {
        const current = live[row.id]
        return current ? { ...row, status: current.status, finishedAt: row.finishedAt ?? current.finishedAt, usage: current.usage } : row
      }),
    [data, live]
  )
  const hits = useMemo(() => (search.state.status === 'ready' ? filterHits(search.state.hits, filters, live) : []), [search.state, filters, live])
  const projectName = (id: string | undefined): string | undefined => (id ? projects.find((p) => p.id === id)?.name : undefined)
  const factoryName = (id: string): string | undefined => factories.find((f) => f.id === id)?.name
  const filtered = isFiltered(filters)

  // Only what is on screen can stay selected, and never a run that is still going: a changed filter drops the rest.
  const ids = rows.filter((r) => !isActiveStatus(r.status)).map((r) => r.id)
  const chosen = ids.filter((id) => selected.has(id))
  const leaveSelection = (): void => useHistoryView.setState({ selecting: false, selected: new Set() })
  const bulk = useBusy<'archive' | 'delete'>()
  const done = (title: string, result: { done: number; skipped: number }): void => {
    toast.success(title, `${pluralize(result.done, 'run')}${result.skipped > 0 ? `, ${result.skipped} skipped` : ''}`)
    leaveSelection()
    reload()
  }
  const archiveChosen = async (restore: boolean): Promise<void> => {
    try {
      done(restore ? 'Runs restored' : 'Runs archived', await api.runs.archive(chosen, !restore))
    } catch (e) {
      toast.error('Could not update the runs', errorMessage(e))
    }
  }
  const deleteChosen = async (): Promise<void> => {
    const count = pluralize(chosen.length, 'run')
    const ok = await confirm({
      title: `Delete ${count}?`,
      message: 'The runs and their full logs are removed from History. This cannot be undone. To keep them out of the way instead, archive them.',
      confirmLabel: `Delete ${count}`,
      danger: true
    })
    if (!ok) return
    try {
      done('Runs deleted', await api.runs.deleteMany(chosen))
    } catch (e) {
      toast.error('Could not delete the runs', errorMessage(e))
    }
  }

  const groups = useMemo(() => groupByDay(rows, Date.now()), [rows])
  const choose = (id: string, on: boolean): void => setSelected(new Set(on ? [...chosen, id] : chosen.filter((c) => c !== id)))

  return (
    <div className="page">
      <PageHeader
        title="History"
        // At the limit the number would be the limit, not how many runs there are.
        {...(data && !search.active && rows.length > 0 && rows.length < LIST_LIMIT ? { count: rows.length } : {})}
        actions={
          <>
            <div className="history__search">
              <SearchField aria-label="Search runs" placeholder="Search tasks, instructions and answers" value={query} onValueChange={(next) => change({ query: next })} hint={<Kbd shortcut="/" />} data-search-input />
            </div>
            {search.active ? null : <Button aria-pressed={selecting} disabled={!selecting && ids.length === 0} onClick={() => (selecting ? leaveSelection() : useHistoryView.setState({ selecting: true }))}>{selecting ? 'Done' : 'Select'}</Button>}
          </>
        }
      >
        <ViewSwitch board={false} />
      </PageHeader>
      <CompareRunsDialog ids={comparing} onClose={() => setComparing(undefined)} />
      <div className="page__bar history__filters">
        <Select aria-label="Filter by status" value={status} onChange={(e) => change({ status: e.target.value as RunStatus | '' })}>
          <option value="">All statuses</option>
          {STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
        </Select>
        {projects.length > 0 ? (
          // A factory belongs to one project: another project would leave nothing to show.
          <Select aria-label="Filter by project" value={projectId} onChange={(e) => change({ projectId: e.target.value, factoryId: '' })}>
            <option value="">All projects</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}{p.archivedAt ? ' (archived)' : ''}</option>)}
          </Select>
        ) : null}
        <Select aria-label="Filter by factory" value={factoryId} onChange={(e) => change({ factoryId: e.target.value })}>
          <option value="">All factories</option>
          {factories.filter((f) => !projectId || f.projectId === projectId || f.id === factoryId).map((f) => <option key={f.id} value={f.id}>{f.name}{f.archivedAt ? ' (archived)' : ''}</option>)}
        </Select>
        <Select aria-label="Archived runs" value={archived} onChange={(e) => change({ archived: e.target.value as HistoryFilters['archived'] })}>
          <option value="hide">Without archived</option>
          <option value="include">With archived</option>
          <option value="only">Only archived</option>
        </Select>
        {filtered ? <Button variant="ghost" onClick={() => setFilters(NO_FILTERS)}>Clear filters</Button> : null}
        <span className="spacer" />
        <SavedViewsMenu current={filters} active={filtered} factoryName={factoryName} projectName={projectName} onApply={(view) => setFilters({ query: view.query, status: view.status, factoryId: view.factoryId, projectId: view.projectId, archived: view.archived })} />
      </div>

      {selecting && !search.active ? (
        <div className="page__bar history__selection" role="region" aria-label="Selected runs">
          <Button size="sm" variant="danger" icon="trash" disabled={chosen.length === 0 || bulk.busy === 'archive'} loading={bulk.busy === 'delete'} onClick={() => void bulk.run('delete', deleteChosen)}>Delete…</Button>
          <Button size="sm" variant="ghost" disabled={ids.length === 0} onClick={() => setSelected(new Set(chosen.length === ids.length ? [] : ids))}>
            {chosen.length === ids.length && ids.length > 0 ? 'Select none' : `Select all ${ids.length}`}
          </Button>
          <span role="status" aria-live="polite">{chosen.length === 0 ? 'Choose runs to archive, delete or compare' : `${chosen.length} selected`}</span>
          <span className="spacer" />
          <Button size="sm" disabled={chosen.length !== 2} onClick={() => chosen[0] && chosen[1] && setComparing([chosen[0], chosen[1]])}>{chosen.length === 2 ? 'Compare' : 'Compare (choose two)'}</Button>
          <Button size="sm" icon={archived === 'only' ? 'refresh' : 'archive'} disabled={chosen.length === 0 || bulk.busy === 'delete'} loading={bulk.busy === 'archive'} onClick={() => void bulk.run('archive', () => archiveChosen(archived === 'only'))}>
            {archived === 'only' ? 'Restore' : 'Archive'}
          </Button>
        </div>
      ) : null}

      <div className="page__body page__body--flush history">
        {search.active ? (
          <section aria-label="Search results" aria-busy={search.state.status === 'loading'}>
            {search.state.status === 'loading' || search.state.status === 'idle' ? (
              <div className="history__wait"><SkeletonBlock rows={6} label="Searching runs" /></div>
            ) : search.state.status === 'error' ? (
              <ErrorState title="Search failed" message={search.state.message} onRetry={search.retry} compact />
            ) : hits.length === 0 ? (
              <EmptyState compact icon="search" title={`Nothing found for “${search.term}”`} description={search.state.hits.length > 0 ? `There are matches in runs the filters leave out.${search.state.hits.length >= SEARCH_LIMIT ? ` Only the first ${SEARCH_LIMIT} were looked at: add a word to narrow it down.` : ''}` : 'The search reads each run’s task, what the model was asked and what it answered. Try fewer or different words.'}>
                {search.state.hits.length > 0 ? <Button onClick={() => setFilters({ ...NO_FILTERS, query })}>Search without filters</Button> : <Button onClick={() => change({ query: '' })}>Clear the search</Button>}
              </EmptyState>
            ) : (
              <>
                <p className="history__note" role="status">{pluralize(hits.length, 'match', 'matches')}{search.state.hits.length >= SEARCH_LIMIT ? `, from the first ${SEARCH_LIMIT} found. Add a word to narrow it down.` : ''}</p>
                <ul className="rows">
                  {hits.map((hit, index) => (
                    <li key={`${hit.run.id}:${hit.where}:${index}`} className="row">
                      <Link to={{ page: 'history', runId: hit.run.id, step: hit.where }} className="row__main hit" data-nav-item>
                        <span className="hit__head">
                          <span className="row__title">{taskTitle(hit.run.input).title}</span>
                          <span className="row__sub">{hit.where === 'input' ? 'In the task' : `In ${hit.title}`} · {facts(hit.run, projectName(hit.run.projectId))}</span>
                          <span className="row__end"><RunState status={live[hit.run.id]?.status ?? hit.run.status} /> {formatRelative(hit.run.startedAt)}</span>
                        </span>
                        <span className="hit__snippet">
                          {highlightSegments(hit.snippet, search.term).map((segment, i) => (segment.match ? <mark key={i}>{segment.text}</mark> : <span key={i}>{segment.text}</span>))}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        ) : error ? (
          <ErrorState title="Could not load history" message={error} onRetry={reload} />
        ) : loading && !data ? (
          <div className="history__wait"><SkeletonBlock rows={8} label="Loading runs" /></div>
        ) : rows.length === 0 ? (
          <EmptyState icon="history" title={filtered ? 'No runs match these filters' : 'No runs yet'} description={filtered ? undefined : 'A run appears here as soon as you start a factory.'}>
            {filtered ? <Button onClick={() => setFilters(NO_FILTERS)}>Clear filters</Button> : <Button variant="primary" onClick={() => navigate({ page: 'factories' })}>Go to factories</Button>}
          </EmptyState>
        ) : (
          <section aria-label="Runs">
            {groups.map((group) => (
              <Fragment key={group.label}>
                <RowsHeading count={group.runs.length}>{group.label}</RowsHeading>
                <Rows label={group.label}>
                  {group.runs.map((row) => (
                    <Row
                      key={row.id}
                      to={{ page: 'history', runId: row.id }}
                      {...(selecting ? { before: <span className="history__check"><Checkbox aria-label={`Select ${taskTitle(row.input).title}`} checked={selected.has(row.id)} disabled={isActiveStatus(row.status)} onChange={(on) => choose(row.id, on)} /></span> } : {})}
                      selected={selecting && selected.has(row.id)}
                      icon={<StatusIcon status={row.status} />}
                      title={taskTitle(row.input).title}
                      sub={facts(row, projectId ? undefined : projectName(row.projectId))}
                      end={
                        <>
                          {row.status === 'succeeded' ? null : <RunState status={row.status} />}
                          <span className="history__cost"><CostLabel usage={row.usage} focusable={false} /></span>
                          <span className="history__took">{formatDuration((row.finishedAt ?? Date.now()) - row.startedAt)}</span>
                          <span className="history__when">{formatRelative(row.startedAt)}</span>
                        </>
                      }
                    />
                  ))}
                </Rows>
              </Fragment>
            ))}
            {rows.length >= LIST_LIMIT ? <p className="history__note" role="note">These are the latest {LIST_LIMIT} runs. Search or filter to find older ones.</p> : null}
          </section>
        )}
      </div>
    </div>
  )
}
