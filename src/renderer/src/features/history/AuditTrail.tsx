import { useMemo, useState } from 'react'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { CodeBlock } from '@/components/CodeBlock'
import { CopyButton } from '@/components/CopyButton'
import { DataTable } from '@/components/DataTable'
import { Disclosure } from '@/components/Disclosure'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Segmented } from '@/components/Fields'
import { SearchInput } from '@/components/SearchInput'
import { SkeletonBlock } from '@/components/Skeleton'
import { ResultCount, Toolbar } from '@/components/Toolbar'
import { formatClock } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { filterByWords } from '@/lib/listFilter'
import { describeEvent, eventLabel, eventTone } from './auditDetails'

type View = 'table' | 'json'

/** Chronological audit trail of a run, with a raw JSON view. `refreshKey` re-fetches when the run changes. */
export function AuditTrail({ runId, refreshKey }: { runId: string; refreshKey: string }) {
  const { data: events, error, loading, reload } = useAsync(() => api.runs.events(runId), [runId, refreshKey])
  const [view, setView] = useState<View>('table')
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set())
  const [query, setQuery] = useState('')
  const shown = useMemo(() => filterByWords(events ?? [], query, (e) => `${eventLabel(e.type)} ${e.type} ${describeEvent(e)}`), [events, query])

  if (error && !events) return <ErrorState title="Could not load the audit trail" message={error} onRetry={reload} />
  if (loading && !events) return <SkeletonBlock rows={8} label="Loading audit trail" />
  if (!events || events.length === 0) return <EmptyState icon="list" title="No events recorded" description="Events appear here as the run progresses." />

  const start = events[0]?.ts ?? 0
  const json = JSON.stringify(events, null, 2)
  const filtering = view === 'table' && query.trim() !== ''

  return (
    <div className="audit">
      {error ? (
        <div className="callout callout--warning" role="status">
          <div className="callout__body">
            Could not refresh the audit trail: {error}. This is what was loaded before.{' '}
            <Button variant="link" onClick={reload}>Try again</Button>
          </div>
        </div>
      ) : null}
      <Toolbar className="audit__bar" end={<CopyButton text={json} label="Copy JSON" />}>
        <Segmented<View> size="sm" label="View" value={view} options={[{ value: 'table', label: 'Timeline' }, { value: 'json', label: 'JSON' }]} onChange={setView} />
        {view === 'table' && events.length > 12 ? (
          <SearchInput aria-label="Filter events" placeholder="Filter events" value={query} onChange={setQuery} autoComplete="off" spellCheck={false} />
        ) : null}
        <ResultCount count={filtering ? shown.length : events.length} total={events.length} noun="event" />
      </Toolbar>
      {view === 'json' ? (
        <CodeBlock label="Audit trail as JSON" maxHeight="lg">{json}</CodeBlock>
      ) : (
        <div className="audit__table-wrap">
          <DataTable dense className="audit__table">
            <caption className="sr-only">Run events in order</caption>
            <thead>
              <tr><th scope="col">#</th><th scope="col">Time</th><th scope="col">Event</th><th scope="col">Details</th></tr>
            </thead>
            <tbody>
              {shown.map((event) => (
                <tr key={event.seq} className="audit__row">
                  <td className="mono faint">{event.seq}</td>
                  <td className="mono">
                    {formatClock(event.ts)}
                    <span className="faint"> +{((event.ts - start) / 1000).toFixed(1)}s</span>
                  </td>
                  <td><Badge tone={eventTone(event)} title={event.type}>{eventLabel(event.type)}</Badge></td>
                  <td>
                    <Disclosure
                      variant="row"
                      className="audit__detail"
                      label={describeEvent(event)}
                      open={open.has(event.seq)}
                      onToggle={(next) =>
                        setOpen((current) => {
                          const copy = new Set(current)
                          if (next) copy.add(event.seq)
                          else copy.delete(event.seq)
                          return copy
                        })
                      }
                    >
                      <CodeBlock maxHeight="md">{JSON.stringify(event, null, 2)}</CodeBlock>
                    </Disclosure>
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
          {shown.length === 0 ? (
            <EmptyState compact icon="search" title={`No event matches “${query.trim()}”`}>
              <Button onClick={() => setQuery('')}>Clear filters</Button>
            </EmptyState>
          ) : null}
        </div>
      )}
    </div>
  )
}
