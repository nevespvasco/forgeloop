import { useMemo, useState } from 'react'
import { DataTable } from '@nevespvasco/dark-ui-kit'
import type { RunEvent } from '@shared/domain'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { CopyButton } from '@/components/CopyButton'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Segmented } from '@/components/Fields'
import { SearchInput } from '@/components/SearchInput'
import { SkeletonBlock } from '@/components/Skeleton'
import { formatClock } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { filterByWords } from '@/lib/listFilter'
import { describeEvent, eventLabel, eventTone } from './auditDetails'

type View = 'table' | 'json'

/** Chronological audit trail of a run, with a raw JSON view. `refreshKey` re-fetches when the run changes. */
export function AuditTrail({ runId, refreshKey }: { runId: string; refreshKey: string }) {
  const { data: events, error, loading, reload } = useAsync(() => api.runs.events(runId), [runId, refreshKey])
  const [view, setView] = useState<View>('table')
  const [query, setQuery] = useState('')
  const shown = useMemo(() => filterByWords(events ?? [], query, (e) => `${eventLabel(e.type)} ${e.type} ${describeEvent(e)}`), [events, query])

  if (error) return <ErrorState title="Could not load the audit trail" message={error} onRetry={reload} />
  if (loading && !events) return <SkeletonBlock rows={8} label="Loading audit trail" />
  if (!events || events.length === 0) return <EmptyState icon="list" title="No events recorded" description="Events appear here as the run progresses." />

  const start = events[0]?.ts ?? 0
  const json = JSON.stringify(events, null, 2)

  return (
    <div className="audit">
      <div className="audit__bar">
        <Segmented<View> size="sm" label="View" value={view} options={[{ value: 'table', label: 'Timeline' }, { value: 'json', label: 'JSON' }]} onChange={setView} />
        {view === 'table' && events.length > 12 ? (
          <SearchInput aria-label="Filter events" placeholder="Filter events" value={query} onChange={setQuery} autoComplete="off" spellCheck={false} />
        ) : null}
        <span className="muted" aria-live="polite">{view === 'table' && query.trim() ? `${shown.length} of ${events.length} events` : `${events.length} events`}</span>
        <span className="spacer" />
        <CopyButton text={json} label="Copy JSON" />
      </div>
      {view === 'json' ? (
        <pre className="audit__json" tabIndex={0} aria-label="Audit trail as JSON">{json}</pre>
      ) : (
        <div className="audit__table-wrap">
          <DataTable<RunEvent>
            className="audit__table"
            columns={[
              { id: 'seq', header: '#', width: '3.5rem', cell: (e) => <span className="mono faint">{e.seq}</span> },
              {
                id: 'time',
                header: 'Time',
                width: '11rem',
                cell: (e) => (
                  <span className="mono">
                    {formatClock(e.ts)}
                    <span className="faint"> +{((e.ts - start) / 1000).toFixed(1)}s</span>
                  </span>
                )
              },
              { id: 'event', header: 'Event', width: '11rem', cell: (e) => <Badge tone={eventTone(e)} title={e.type}>{eventLabel(e.type)}</Badge> },
              { id: 'details', header: 'Details', cell: (e) => <span title={describeEvent(e)}>{describeEvent(e)}</span> }
            ]}
            rows={shown}
            getRowId={(e) => String(e.seq)}
          />
          {shown.length === 0 ? (
            <p className="muted audit__none">
              No event matches “{query.trim()}”. <button type="button" className="link-button" onClick={() => setQuery('')}>Clear the filter</button>
            </p>
          ) : null}
        </div>
      )}
    </div>
  )
}
