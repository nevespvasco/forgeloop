import { useMemo, useState } from 'react'
import type { Run, StepRun } from '@shared/domain'
import { formatUsd } from '@shared/domain-helpers'
import { api } from '@/api'
import { statusLabel } from '@/components/Badge'
import { Button } from '@/components/Button'
import { ErrorState } from '@/components/EmptyState'
import { Modal } from '@/components/Modal'
import { SkeletonBlock } from '@/components/Skeleton'
import { figuresOf, pairSteps, relativeDelta, type StepPair } from '@/lib/compareRuns'
import { collapseDiff, diffLines, diffStats } from '@/lib/diff'
import { formatCount, formatDuration, formatRelative } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { STEP_STATUS_LABEL } from '@/lib/runs'
import { DiffView } from '../runs/DiffView'

const modelOf = (s: StepRun | undefined): string => (s?.model ? `${s.providerName ?? s.providerId ?? ''} ${s.model}`.trim() : '–')

function StepCompare({ pair }: { pair: StepPair }) {
  const [open, setOpen] = useState(false)
  const l = pair.left
  const r = pair.right
  const dur = (s: StepRun | undefined): number | undefined => (s?.startedAt !== undefined && s.finishedAt !== undefined ? s.finishedAt - s.startedAt : undefined)
  const diff = useMemo(() => {
    if (!open || !l || !r) return undefined
    const ops = diffLines(l.output, r.output)
    return { rows: collapseDiff(ops), stats: diffStats(ops) }
  }, [open, l, r])
  const changed = l && r && l.output !== r.output
  return (
    <li className="compare__step">
      <div className="compare__row">
        <span className="compare__title truncate">{pair.title}</span>
        <span>{l ? STEP_STATUS_LABEL[l.status] : 'Not in this run'}</span>
        <span>{r ? STEP_STATUS_LABEL[r.status] : 'Not in this run'}</span>
        <span className="faint">{dur(l) !== undefined ? formatDuration(dur(l) as number) : '–'} → {dur(r) !== undefined ? formatDuration(dur(r) as number) : '–'}</span>
        <span className="faint truncate" title={`${modelOf(l)} → ${modelOf(r)}`}>{modelOf(l) === modelOf(r) ? modelOf(l) : `${modelOf(l)} → ${modelOf(r)}`}</span>
        {l && r ? (
          <Button size="sm" variant="ghost" aria-expanded={open} disabled={!changed && !open} onClick={() => setOpen((v) => !v)}>
            {changed ? (open ? 'Hide diff' : 'Show diff') : 'Same output'}
          </Button>
        ) : (
          <span />
        )}
      </div>
      {diff ? <DiffView rows={diff.rows} stats={diff.stats} label={`Output of ${pair.title}, first run to second run`} /> : null}
    </li>
  )
}

function Summary({ a, b }: { a: Run; b: Run }) {
  const fa = figuresOf(a)
  const fb = figuresOf(b)
  const row = (label: string, left: string, right: string, delta: string) => (
    <tr key={label}>
      <th scope="row">{label}</th>
      <td>{left}</td>
      <td>{right}</td>
      <td className="faint">{delta}</td>
    </tr>
  )
  return (
    <table className="compare__summary">
      <thead>
        <tr>
          <th scope="col"><span className="sr-only">Figure</span></th>
          <th scope="col">First run</th>
          <th scope="col">Second run</th>
          <th scope="col">Change</th>
        </tr>
      </thead>
      <tbody>
        {row('Started', formatRelative(a.startedAt), formatRelative(b.startedAt), '')}
        {row('Status', statusLabel(a.status), statusLabel(b.status), '')}
        {row('Time', fa.durationMs !== undefined ? formatDuration(fa.durationMs) : '–', fb.durationMs !== undefined ? formatDuration(fb.durationMs) : '–', relativeDelta(fa.durationMs, fb.durationMs))}
        {row('Tokens', formatCount(fa.tokens), formatCount(fb.tokens), relativeDelta(fa.tokens, fb.tokens))}
        {row('Cost', fa.costUsd !== undefined ? formatUsd(fa.costUsd) : '–', fb.costUsd !== undefined ? formatUsd(fb.costUsd) : '–', relativeDelta(fa.costUsd, fb.costUsd))}
      </tbody>
    </table>
  )
}

/** Two runs side by side: the figures, then each step with what changed in its output. Read-only. */
export function CompareRunsDialog({ ids, onClose }: { ids: readonly [string, string] | undefined; onClose(): void }) {
  const { data, error, loading, reload } = useAsync(async () => (ids ? Promise.all([api.runs.get(ids[0]), api.runs.get(ids[1])]) : undefined), [ids?.[0], ids?.[1]])
  const [a, b] = data ?? []
  const pairs = useMemo(() => (a && b ? pairSteps(a.stepRuns, b.stepRuns) : []), [a, b])
  return (
    <Modal open={ids !== undefined} onClose={onClose} title="Compare runs" size="xl" description={a && b ? `${a.factoryName} and ${b.factoryName}` : undefined} footer={<Button onClick={onClose}>Close</Button>}>
      {loading && !data ? <SkeletonBlock rows={6} label="Loading both runs" /> : null}
      {error ? <ErrorState title="Could not load the runs" message={error} onRetry={reload} compact /> : null}
      {data && (!a || !b) ? <ErrorState title="A run is gone" message="One of the runs no longer exists." compact /> : null}
      {a && b ? (
        <div className="compare">
          <Summary a={a} b={b} />
          <h3 className="compare__heading">Steps</h3>
          <ul className="compare__steps">{pairs.map((p) => <StepCompare key={p.key} pair={p} />)}</ul>
        </div>
      ) : null}
    </Modal>
  )
}
