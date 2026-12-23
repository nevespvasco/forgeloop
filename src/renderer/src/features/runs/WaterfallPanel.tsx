import { useMemo } from 'react'
import { TraceWaterfall } from 'aifactory-ui'
import type { Run } from '@shared/domain'
import { formatUsd } from '@shared/domain-helpers'
import { barsToSpans } from '@/kit/run'
import { useNow } from '@/lib/clock'
import { formatDuration } from '@/lib/format'
import { buildWaterfall } from '@/lib/waterfall'

/**
 * The run on one time axis, as the kit's trace viewer: a span is a step with its time, tokens and cost. The playhead is the run's own
 * clock, so it never plays by itself. A row shows its step beside the list, not a second copy of it here. Mounted only while someone looks at it.
 */
export function WaterfallPanel({ run, active, onSelect }: { run: Run; active: boolean; onSelect(path: string): void }) {
  const tick = useNow()
  const now = active ? tick : (run.finishedAt ?? run.startedAt)
  const { bars, totalMs } = useMemo(() => buildWaterfall(run, now), [run, now])
  const spans = useMemo(() => barsToSpans(bars), [bars])
  if (bars.length < 2) return <p className="muted run-view">The timeline appears once two steps have started.</p>
  return (
    <TraceWaterfall
      className="run-timeline"
      title="Where the time went"
      spanLabel="Step"
      statLabels={['Time', 'Cost', 'Tokens', 'Model steps', 'Commands', 'Errors']}
      spans={spans}
      time={totalMs / 1000}
      liveLabel="Running"
      doneLabel="Finished"
      formatDuration={(seconds) => formatDuration(seconds * 1000)}
      formatCost={formatUsd}
      markSlowest
      selectedSpan={null}
      onSelectedSpanChange={(id) => (id ? onSelect(id) : undefined)}
    />
  )
}
