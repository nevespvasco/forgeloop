import { useMemo, useState } from 'react'
import { TraceWaterfall } from '@nevespvasco/dark-ui-kit'
import type { Run } from '@shared/domain'
import { Collapse } from '@/components/Collapse'
import { useNow } from '@/lib/clock'
import { barsToSpans } from '@/kit/run'
import { buildWaterfall } from '@/lib/waterfall'

/**
 * The run on one time axis, as the kit's trace viewer: a span is a step, nested like the run's loops and parallel groups,
 * with its time, tokens and cost. The playhead is the run's own clock, so it never plays by itself.
 */
export function WaterfallPanel({ run, active }: { run: Run; active: boolean; onSelect(path: string): void }) {
  const [open, setOpen] = useState(false)
  // The clock only ticks while the panel is open on a run that is still going.
  const tick = useNow()
  const now = open && active ? tick : (run.finishedAt ?? run.startedAt)
  const { bars, totalMs } = useMemo(() => buildWaterfall(run, now), [run, now])
  const spans = useMemo(() => barsToSpans(bars), [bars])
  if (bars.length < 2) return null

  return (
    <section className="waterfall" aria-label="Run timeline">
      <button type="button" className="link-button" aria-expanded={open} aria-controls="run-waterfall" onClick={() => setOpen((v) => !v)}>
        {open ? 'Hide timeline' : 'Show timeline'}
      </button>
      <Collapse open={open} id="run-waterfall">
        <div className="waterfall__body">
          <TraceWaterfall className="waterfall__trace" title="Timeline" spans={spans} time={totalMs / 1000} liveLabel="Running" doneLabel="Finished" markSlowest />
        </div>
      </Collapse>
    </section>
  )
}
