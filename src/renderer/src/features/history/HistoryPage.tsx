import { useEffect, useMemo, useRef, useState } from 'react'
import type { RunStatus, RunSummary } from '@shared/domain'
import { api } from '@/api'
import { Badge, StatusIcon, StatusPill } from '@/components/Badge'
import { Button } from '@/components/Button'
import { CostLabel } from '@/components/CostLabel'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Select } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { SearchInput } from '@/components/SearchInput'
import { Link } from '@/components/Link'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonBlock } from '@/components/Skeleton'
import { Tabs, tabPanelProps } from '@/components/Tabs'
import { errorMessage } from '@/lib/errors'
import { workItemLabel } from '@shared/work'
import { excerpt, formatCount, formatDuration, formatRelative } from '@/lib/format'
import { highlightSegments } from '@/lib/highlight'
import { useAsync, useDebounced, useDocumentTitle } from '@/lib/hooks'
import { toggleSelection } from '@/lib/projectTree'
import { navigate } from '@/lib/router'
import { RUN_STATUS_LABEL, triggerBadge } from '@/lib/runs'
import { RunConsole } from '@/features/runs/RunConsole'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { useTree } from '@/state/tree'
import { useLiveSummaries, useRuns } from '@/state/runs'
import { toast } from '@/state/toasts'
import { AuditTrail } from './AuditTrail'
import { useSplitter } from '@/components/Splitter'
import { useBusy } from '@/lib/useBusy'
import { CompareRunsDialog } from './CompareRunsDialog'
import { SavedViewsMenu } from './SavedViewsMenu'
import { useRunSearch } from './useRunSearch'
import './history.css'
import { Checkbox } from '@/components/Checkbox'

type DetailTab = 'run' | 'audit'

const STATUSES: RunStatus[] = ['running', 'awaiting-approval', 'succeeded', 'failed', 'cancelled']

/** Snippet with the matching words marked. */
function Snippet({ text, query }: { text: string; query: string }) {
  return (
    <span className="hit__snippet">
      {highlightSegments(text, query).map((segment, i) => (segment.match ? <mark key={i}>{segment.text}</mark> : <span key={i}>{segment.text}</span>))}
    </span>
  )
}

function RunMeta({ row }: { row: RunSummary }) {
  const trigger = triggerBadge(row.trigger)
  if (!row.archivedAt && !trigger && !row.origin && row.models.length === 0 && row.usage.costUsd === undefined) return null
  const [first, ...rest] = row.models
  return (
    <span className="history__meta">
      {row.archivedAt ? <Badge icon="archive" title="Archived: hidden unless you ask for archived runs">Archived</Badge> : null}
      {trigger ? <Badge tone="info" icon={trigger.icon}>{trigger.label}</Badge> : null}
      {row.origin ? <Badge icon={row.origin.ref.source === 'github' ? 'branch' : 'file'} title={row.origin.title}>{workItemLabel(row.origin.ref)}</Badge> : null}
      {first ? (
        <span className="history__models truncate" title={row.models.join('\n')}>
          <Icon name="sparkles" size={12} /> {first}{rest.length > 0 ? ` +${rest.length}` : ''}
        </span>
      ) : null}
      {row.usage.costUsd !== undefined ? <span className="history__meta-cost"><CostLabel usage={row.usage} focusable={false} /></span> : null}
    </span>
  )
}

function RunDetail({ runId, step, archived, onDeleted, onArchived }: { runId: string; step?: string; archived: boolean; onDeleted(): void; onArchived(): void }) {
  const [tab, setTab] = useState<DetailTab>('run')
  const status = useRuns((s) => s.live[runId]?.run.status ?? 'unknown')
  const active = status === 'running' || status === 'awaiting-approval'
  const detailBusy = useBusy<'archive' | 'delete'>()

  const archive = async (): Promise<void> => {
    try {
      const result = await api.runs.archive([runId], !archived)
      if (result.done === 0) toast.info('Not changed', 'A run that is still running cannot be archived.')
      else toast.success(archived ? 'Run restored' : 'Run archived', archived ? undefined : 'It stays in History under Archived.')
      onArchived()
    } catch (error) {
      toast.error('Could not update the run', errorMessage(error))
    }
  }

  const remove = async (): Promise<void> => {
    const ok = await confirm({
      title: 'Delete this run?',
      message: 'The run and its audit trail are removed from history. This cannot be undone.',
      confirmLabel: 'Delete run',
      danger: true
    })
    if (!ok) return
    try {
      await api.runs.delete(runId)
      toast.success('Run deleted')
      onDeleted()
    } catch (error) {
      toast.error('Could not delete the run', errorMessage(error))
    }
  }

  return (
    <div className="history__detail">
      <div className="history__detail-bar">
        <Link to={{ page: 'history' }} className="history__back"><Icon name="chevronLeft" size={16} /> All runs</Link>
        <Tabs<DetailTab>
          label="Run details"
          idPrefix="history"
          value={tab}
          onChange={setTab}
          tabs={[{ id: 'run', label: 'Run' }, { id: 'audit', label: 'Audit trail' }]}
        />
        <span className="spacer" />
        <Button variant="ghost" icon={archived ? 'refresh' : 'archive'} disabled={active || detailBusy.busy === 'delete'} loading={detailBusy.busy === 'archive'} onClick={() => void detailBusy.run('archive', archive)}>{archived ? 'Restore' : 'Archive'}</Button>
        <Button variant="danger" icon="trash" disabled={detailBusy.busy === 'archive'} loading={detailBusy.busy === 'delete'} onClick={() => void detailBusy.run('delete', remove)}>Delete…</Button>
      </div>
      <div className="history__detail-body" {...tabPanelProps('history', tab)}>
        {tab === 'run' ? <RunConsole key={runId} runId={runId} origin="history" focusPath={step} /> : <AuditTrail runId={runId} refreshKey={status} />}
      </div>
    </div>
  )
}

export function HistoryPage({ runId, step }: { runId?: string; step?: string }) {
  useDocumentTitle('History · Forgeloop')
  const split = useSplitter('history', { initial: 420, min: 304, max: 720 })
  const [comparing, setComparing] = useState<readonly [string, string] | undefined>(undefined)
  const factories = useCatalog((s) => s.factories.data)
  const projects = useCatalog((s) => s.projects.data)
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<RunStatus | ''>('')
  const [factoryId, setFactoryId] = useState('')
  const [projectId, setProjectId] = useState('')
  const [archived, setArchived] = useState<'hide' | 'only' | 'include'>('hide')
  // Selection mode: pick runs, then archive or delete them together (ADR-0044).
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const anchor = useRef<string | undefined>(undefined)
  const scope = useTree((s) => s.historyScope)
  const setScope = useTree((s) => s.setHistoryScope)
  useEffect(() => {
    // Arrived from "Clean up runs…" in the sidebar: open already narrowed to that project or factory.
    if (!scope) return
    setProjectId(scope.projectId ?? '')
    setFactoryId(scope.factoryId ?? '')
    setArchived(scope.archivedOnly ? 'only' : 'hide')
    setSelecting(scope.select === true)
    setSelected(new Set())
    setScope(null)
  }, [scope, setScope])
  const debounced = useDebounced(query, 250)
  const search = useRunSearch(query)
  const finished = useRuns((s) => s.finishedTick)
  const started = useRuns((s) => s.startedTick)
  const live = useLiveSummaries()

  const { data, error, loading, reload } = useAsync(
    // From two characters the full-text search takes over; a single character still filters the list by name.
    () =>
      api.runs.list({
        query: search.active ? undefined : debounced || undefined,
        status: status || undefined,
        factoryId: factoryId || undefined,
        projectId: projectId || undefined,
        archived,
        limit: 200
      }),
    [search.active ? '' : debounced, status, factoryId, projectId, archived, finished, started]
  )

  const rows = useMemo<RunSummary[]>(
    () =>
      (data ?? []).map((row) => {
        const current = live[row.id]
        return current ? { ...row, status: current.status, finishedAt: current.finishedAt, usage: current.usage } : row
      }),
    [data, live]
  )
  const filtered = query !== '' || status !== '' || factoryId !== '' || projectId !== '' || archived !== 'hide'
  const clearFilters = (): void => {
    setQuery('')
    setStatus('')
    setFactoryId('')
    setProjectId('')
    setArchived('hide')
  }
  const isActiveRun = (row: RunSummary): boolean => row.status === 'running' || row.status === 'awaiting-approval'
  const selectable = rows.filter((r) => !isActiveRun(r))
  const ids = selectable.map((r) => r.id)
  // Only what is on screen can stay selected: a changed filter drops the rest.
  const chosen = ids.filter((id) => selected.has(id))
  const leaveSelection = (): void => {
    setSelecting(false)
    setSelected(new Set())
    anchor.current = undefined
  }
  const pick = (id: string, shift: boolean): void => {
    setSelected(toggleSelection(selected, ids, id, { shift, anchor: anchor.current }))
    anchor.current = id
  }
  const bulk = useBusy<'archive' | 'delete'>()
  const archiveChosen = async (restore: boolean): Promise<void> => {
    try {
      const result = await api.runs.archive(chosen, !restore)
      toast.success(restore ? 'Runs restored' : 'Runs archived', `${result.done} ${result.done === 1 ? 'run' : 'runs'}${result.skipped > 0 ? `, ${result.skipped} skipped` : ''}`)
      leaveSelection()
      reload()
    } catch (error) {
      toast.error('Could not update the runs', errorMessage(error))
    }
  }
  const deleteChosen = async (): Promise<void> => {
    const ok = await confirm({
      title: `Delete ${chosen.length} ${chosen.length === 1 ? 'run' : 'runs'}?`,
      message: 'The runs and their audit trails are removed from history. This cannot be undone. To keep them, archive them instead.',
      confirmLabel: `Delete ${chosen.length} ${chosen.length === 1 ? 'run' : 'runs'}`,
      danger: true
    })
    if (!ok) return
    try {
      const result = await api.runs.deleteMany(chosen)
      toast.success('Runs deleted', `${result.done} ${result.done === 1 ? 'run' : 'runs'}${result.skipped > 0 ? `, ${result.skipped} skipped` : ''}`)
      leaveSelection()
      reload()
      if (runId && chosen.includes(runId)) navigate({ page: 'history' })
    } catch (error) {
      toast.error('Could not delete the runs', errorMessage(error))
    }
  }
  const hits = useMemo(
    () =>
      search.state.status === 'ready'
        ? search.state.hits.filter((h) => (!status || (live[h.run.id]?.status ?? h.run.status) === status) && (!factoryId || h.run.factoryId === factoryId))
        : [],
    [search.state, status, factoryId, live]
  )

  return (
    <div className={`page page--fill history${runId ? ' history--detail' : ''}`}>
      <PageHeader title="History" subtitle="Every run, with its prompts, output and audit trail." />
      <CompareRunsDialog ids={comparing} onClose={() => setComparing(undefined)} />
      <div className="history__layout" style={split.style}>
        <section className="history__list" aria-label="Runs">
          <div className="toolbar">
            <SearchInput aria-label="Search runs" placeholder="Search tasks, prompts and output" value={query} onChange={setQuery} hotkey data-search-input />
            <Select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value as RunStatus | '')}>
              <option value="">All statuses</option>
              {STATUSES.map((s) => <option key={s} value={s}>{RUN_STATUS_LABEL[s]}</option>)}
            </Select>
            <Select aria-label="Filter by factory" value={factoryId} onChange={(e) => setFactoryId(e.target.value)}>
              <option value="">All factories</option>
              {factories.map((f) => <option key={f.id} value={f.id}>{f.name}{f.archivedAt ? ' (archived)' : ''}</option>)}
            </Select>
            {projects.length > 0 ? (
              <Select aria-label="Filter by project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">All projects</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}{p.archivedAt ? ' (archived)' : ''}</option>)}
              </Select>
            ) : null}
            <Select aria-label="Archived runs" value={archived} onChange={(e) => setArchived(e.target.value as 'hide' | 'only' | 'include')}>
              <option value="hide">Hide archived</option>
              <option value="include">Include archived</option>
              <option value="only">Archived only</option>
            </Select>
            <SavedViewsMenu
              current={{ query, status, factoryId, projectId, archived }}
              active={filtered}
              factoryName={(id) => factories.find((f) => f.id === id)?.name}
              projectName={(id) => projects.find((p) => p.id === id)?.name}
              onApply={(v) => {
                setQuery(v.query)
                setStatus(v.status)
                setFactoryId(v.factoryId)
                setProjectId(v.projectId)
                setArchived(v.archived)
              }}
            />
            <Button
              icon="check"
              aria-pressed={selecting}
              disabled={search.active}
              title={search.active ? 'Clear the search to select runs' : 'Select runs to archive or delete'}
              onClick={() => (selecting ? leaveSelection() : setSelecting(true))}
            >
              {selecting ? 'Done' : 'Select'}
            </Button>
          </div>

          {selecting && !search.active ? (
            <div className="history__selection" role="region" aria-label="Selected runs">
              <span role="status" aria-live="polite">{chosen.length === 0 ? 'Choose runs' : `${chosen.length} selected`}</span>
              <Button size="sm" variant="danger" icon="trash" disabled={chosen.length === 0 || bulk.busy === 'archive'} loading={bulk.busy === 'delete'} onClick={() => void bulk.run('delete', deleteChosen)}>Delete…</Button>
              <span className="spacer" />
              <Button size="sm" variant="ghost" onClick={() => setSelected(new Set(chosen.length === ids.length ? [] : ids))} disabled={ids.length === 0}>
                {chosen.length === ids.length && ids.length > 0 ? 'Clear selection' : `Select all shown (${ids.length})`}
              </Button>
              {archived === 'only' ? (
                <Button size="sm" icon="refresh" disabled={chosen.length === 0 || bulk.busy === 'delete'} loading={bulk.busy === 'archive'} onClick={() => void bulk.run('archive', () => archiveChosen(true))}>Restore</Button>
              ) : (
                <Button size="sm" icon="archive" disabled={chosen.length === 0 || bulk.busy === 'delete'} loading={bulk.busy === 'archive'} onClick={() => void bulk.run('archive', () => archiveChosen(false))}>Archive</Button>
              )}
              <Button size="sm" icon="layers" disabled={chosen.length !== 2} title={chosen.length === 2 ? 'Compare the two selected runs' : 'Select exactly two runs to compare'} onClick={() => chosen[0] && chosen[1] && setComparing([chosen[0], chosen[1]])}>Compare</Button>
            </div>
          ) : null}

          {search.active ? (
            <section className="history__hits" aria-label="Search results" aria-busy={search.state.status === 'loading'}>
              {search.state.status === 'loading' || search.state.status === 'idle' ? (
                <SkeletonBlock rows={6} label="Searching runs" />
              ) : search.state.status === 'error' ? (
                <ErrorState title="Search failed" message={search.state.message} onRetry={search.retry} compact />
              ) : hits.length === 0 ? (
                <EmptyState compact icon="search" title={`No matches for “${search.term}”`} description="Search covers each run's task, rendered prompts and outputs. Try fewer or different words, or clear the filters.">
                  <Button onClick={clearFilters}>Clear search</Button>
                </EmptyState>
              ) : (
                <>
                  <p className="muted history__hits-count" role="status">{hits.length} {hits.length === 1 ? 'match' : 'matches'} for “{search.term}”</p>
                  <ul className="history__hit-list">
                    {hits.map((hit, index) => {
                      const row = live[hit.run.id]?.status ?? hit.run.status
                      const selected = hit.run.id === runId && (step ?? 'input') === hit.where
                      return (
                        <li key={`${hit.run.id}:${hit.where}:${index}`} className={`hit${selected ? ' is-selected' : ''}`}>
                          <Link
                            to={{ page: 'history', runId: hit.run.id, step: hit.where }}
                            className="hit__link"
                            data-nav-item
                            aria-current={selected ? 'true' : undefined}
                          >
                            <span className="hit__head">
                              <StatusIcon status={row} />
                              <span className="hit__factory truncate">{hit.run.factoryName}</span>
                              <span className="spacer" />
                              <span className="faint">{formatRelative(hit.run.startedAt)}</span>
                              <Badge tone={hit.where === 'input' ? 'accent' : 'neutral'}>{hit.title}</Badge>
                            </span>
                            <Snippet text={hit.snippet} query={search.term} />
                          </Link>
                        </li>
                      )
                    })}
                  </ul>
                </>
              )}
            </section>
          ) : error ? (
            <ErrorState title="Could not load history" message={error} onRetry={reload} />
          ) : loading && !data ? (
            <SkeletonBlock rows={8} label="Loading runs" />
          ) : rows.length === 0 ? (
            <EmptyState
              compact
              icon="history"
              title={filtered ? 'No runs match these filters' : 'No runs yet'}
              description={filtered ? 'Try clearing the search or filters.' : 'Runs appear here as soon as you start a factory.'}
            >
              {filtered ? (
                <Button onClick={clearFilters}>Clear filters</Button>
              ) : (
                <Button variant="primary" onClick={() => navigate({ page: 'factories' })}>Go to factories</Button>
              )}
            </EmptyState>
          ) : (
            <div className="history__table-wrap">
              <table className="history__table">
                <caption className="sr-only">Runs, newest first</caption>
                <thead>
                  <tr>
                    {selecting ? <th scope="col" className="history__col-pick"><span className="sr-only">Select</span></th> : null}
                    <th scope="col"><span className="sr-only">Status</span></th>
                    <th scope="col">Run</th>
                    <th scope="col" className="history__col-status">Status</th>
                    <th scope="col" className="history__col-meta">Duration / tokens</th>
                    <th scope="col" className="history__col-when">When</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={row.id}
                      className={`${row.id === runId ? 'is-selected' : ''}${row.archivedAt ? ' is-archived' : ''}`.trim() || undefined}
                      onClick={(e) => (selecting ? (isActiveRun(row) ? undefined : pick(row.id, e.shiftKey)) : navigate({ page: 'history', runId: row.id }))}
                    >
                      {selecting ? (
                        <td className="history__col-pick">
                          {/* Shift-click picks a range, so the click is read here, where the shift key is. */}
                          <span
                            title={isActiveRun(row) ? 'Cancel the run before archiving or deleting it' : undefined}
                            onClick={(e) => {
                              e.stopPropagation()
                              if (!isActiveRun(row)) pick(row.id, e.shiftKey)
                            }}
                          >
                            <Checkbox
                              aria-label={`Select run of ${row.factoryName}: ${excerpt(row.input, 40) || 'Empty task'}`}
                              checked={selected.has(row.id)}
                              disabled={isActiveRun(row)}
                              onChange={() => undefined}
                            />
                          </span>
                        </td>
                      ) : null}
                      <td><StatusIcon status={row.status} /></td>
                      <td>
                        <div className="history__run">
                          <Link
                            to={{ page: 'history', runId: row.id }}
                            data-nav-item
                            aria-current={row.id === runId ? 'true' : undefined}
                            onClick={(e) => e.stopPropagation()}
                          >
                            {row.factoryName}
                          </Link>
                          <span className="history__task truncate">{excerpt(row.input, 80) || 'Empty task'}</span>
                          <RunMeta row={row} />
                        </div>
                      </td>
                      <td className="history__col-status"><StatusPill status={row.status} /></td>
                      <td className="history__col-meta mono">
                        {formatDuration((row.finishedAt ?? Date.now()) - row.startedAt)}
                        <span className="faint"> · {formatCount(row.usage.inputTokens + row.usage.outputTokens)} tok</span>
                        {row.usage.costUsd !== undefined ? <span className="history__cost"> · <CostLabel usage={row.usage} focusable={false} /></span> : null}
                      </td>
                      <td className="history__col-when faint">{formatRelative(row.startedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {rows.length >= 200 ? <p className="faint history__limit" role="note">Showing the latest 200 runs. Search or use the filters to find older ones.</p> : null}
            </div>
          )}
        </section>

        {split.handle}
        <section className="history__pane" aria-label="Run details">
          {runId ? (
            <RunDetail
              key={runId}
              runId={runId}
              step={step}
              archived={rows.find((r) => r.id === runId)?.archivedAt !== undefined}
              onDeleted={() => { reload(); navigate({ page: 'history' }) }}
              onArchived={reload}
            />
          ) : (
            <EmptyState icon="history" title="Select a run" description="Pick a run on the left to see its steps, output and audit trail. Use j and k to move, Enter to open." />
          )}
        </section>
      </div>
    </div>
  )
}
