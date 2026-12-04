import { useMemo, useState } from 'react'
import type { RunStatus, RunSummary } from '@shared/domain'
import { api } from '@/api'
import { Badge, StatusIcon, StatusPill } from '@/components/Badge'
import { Button } from '@/components/Button'
import { CostLabel } from '@/components/CostLabel'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Select } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Kbd } from '@/components/Kbd'
import { Link } from '@/components/Link'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonBlock } from '@/components/Skeleton'
import { Tabs, tabPanelProps } from '@/components/Tabs'
import { errorMessage } from '@/lib/errors'
import { workItemLabel } from '@shared/work'
import { excerpt, formatCount, formatDuration, formatRelative } from '@/lib/format'
import { highlightSegments } from '@/lib/highlight'
import { useAsync, useDebounced, useDocumentTitle } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { RUN_STATUS_LABEL, triggerBadge } from '@/lib/runs'
import { RunConsole } from '@/features/runs/RunConsole'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { useLiveSummaries, useRuns } from '@/state/runs'
import { toast } from '@/state/toasts'
import { AuditTrail } from './AuditTrail'
import { useRunSearch } from './useRunSearch'
import './history.css'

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
  if (!trigger && !row.origin && row.models.length === 0 && row.usage.costUsd === undefined) return null
  const [first, ...rest] = row.models
  return (
    <span className="history__meta">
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

function RunDetail({ runId, step, onDeleted }: { runId: string; step?: string; onDeleted(): void }) {
  const [tab, setTab] = useState<DetailTab>('run')
  const status = useRuns((s) => s.live[runId]?.run.status ?? 'unknown')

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
        <Button variant="ghost" icon="trash" onClick={() => void remove()}>Delete</Button>
      </div>
      <div className="history__detail-body" {...tabPanelProps('history', tab)}>
        {tab === 'run' ? <RunConsole key={runId} runId={runId} origin="history" focusPath={step} /> : <AuditTrail runId={runId} refreshKey={status} />}
      </div>
    </div>
  )
}

export function HistoryPage({ runId, step }: { runId?: string; step?: string }) {
  useDocumentTitle('History · Forgeloop')
  const factories = useCatalog((s) => s.factories.data)
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<RunStatus | ''>('')
  const [factoryId, setFactoryId] = useState('')
  const debounced = useDebounced(query, 250)
  const search = useRunSearch(query)
  const finished = useRuns((s) => s.finishedTick)
  const started = useRuns((s) => s.startedTick)
  const live = useLiveSummaries()

  const { data, error, loading, reload } = useAsync(
    // From two characters the full-text search takes over; a single character still filters the list by name.
    () => api.runs.list({ query: search.active ? undefined : debounced || undefined, status: status || undefined, factoryId: factoryId || undefined, limit: 200 }),
    [search.active ? '' : debounced, status, factoryId, finished, started]
  )

  const rows = useMemo<RunSummary[]>(
    () =>
      (data ?? []).map((row) => {
        const current = live[row.id]
        return current ? { ...row, status: current.status, finishedAt: current.finishedAt, usage: current.usage } : row
      }),
    [data, live]
  )
  const filtered = query !== '' || status !== '' || factoryId !== ''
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
      <div className="history__layout">
        <section className="history__list" aria-label="Runs">
          <div className="toolbar">
            <div className="search">
              <Icon name="search" />
              <input
                className="input"
                type="search"
                data-search-input
                aria-label="Search runs"
                placeholder="Search tasks, prompts and output"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && query) {
                    e.stopPropagation()
                    setQuery('')
                  }
                }}
              />
              {query ? null : <span className="search__hint"><Kbd shortcut="/" /></span>}
            </div>
            <Select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value as RunStatus | '')}>
              <option value="">All statuses</option>
              {STATUSES.map((s) => <option key={s} value={s}>{RUN_STATUS_LABEL[s]}</option>)}
            </Select>
            <Select aria-label="Filter by factory" value={factoryId} onChange={(e) => setFactoryId(e.target.value)}>
              <option value="">All factories</option>
              {factories.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </Select>
          </div>

          {search.active ? (
            <section className="history__hits" aria-label="Search results" aria-busy={search.state.status === 'loading'}>
              {search.state.status === 'loading' || search.state.status === 'idle' ? (
                <SkeletonBlock rows={6} label="Searching runs" />
              ) : search.state.status === 'error' ? (
                <ErrorState title="Search failed" message={search.state.message} onRetry={search.retry} compact />
              ) : hits.length === 0 ? (
                <EmptyState compact icon="search" title={`No matches for “${search.term}”`} description="Search covers each run's task, rendered prompts and outputs. Try fewer or different words, or clear the filters.">
                  <Button onClick={() => { setQuery(''); setStatus(''); setFactoryId('') }}>Clear search</Button>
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
                <Button onClick={() => { setQuery(''); setStatus(''); setFactoryId('') }}>Clear filters</Button>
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
                      className={row.id === runId ? 'is-selected' : undefined}
                      onClick={() => navigate({ page: 'history', runId: row.id })}
                    >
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

        <section className="history__pane" aria-label="Run details">
          {runId ? (
            <RunDetail key={runId} runId={runId} step={step} onDeleted={() => { reload(); navigate({ page: 'history' }) }} />
          ) : (
            <EmptyState icon="history" title="Select a run" description="Pick a run on the left to see its steps, output and audit trail. Use j and k to move, Enter to open." />
          )}
        </section>
      </div>
    </div>
  )
}
