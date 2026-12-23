import type { Run, ScoreRecord } from '@shared/domain'
import { formatUsd } from '@shared/domain-helpers'
import { presetName } from '@shared/model-presets'
import { scoreAverage } from '@shared/scoring-helpers'
import { api } from '@/api'
import { statusLabel } from '@/components/Badge'
import { formatCount, formatDuration } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { runDurationMs } from '@/lib/runs'
import { useCatalog } from '@/state/catalog'

interface Column {
  run: Run
  scores: ScoreRecord[]
}

const tokensOf = (run: Run): number => run.usage.inputTokens + run.usage.outputTokens
const roundsOf = (run: Run): number => run.stepRuns.filter((s) => /@\d+$/.test(s.path) || s.kind === 'loop').length
const scoreText = (scores: readonly ScoreRecord[]): string => {
  const avg = scoreAverage(scores)
  return avg.mean === undefined ? '–' : `${Math.round(avg.mean * 100)}%`
}

/**
 * A comparison run next to the run it repeats (ADR-0148): same task, same commit, another preset. Read-only: what each cost, how long
 * it took, how it ended and how it scored (ADR-0147).
 */
export function ComparePanel({ run, onOpenRun }: { run: Run; onOpenRun(runId: string): void }) {
  const saved = useCatalog((s) => s.settings.data?.savedPresets)
  const otherId = run.comparedWith?.runId
  const { data } = useAsync(async (): Promise<Column[] | undefined> => {
    if (!otherId) return undefined
    const other = await api.runs.get(otherId)
    if (!other) return undefined
    const [a, b] = await Promise.all([api.scores.list({ runId: other.id }), api.scores.list({ runId: run.id })])
    return [{ run: other, scores: a }, { run, scores: b }]
  }, [otherId, run.id, run.status])
  if (!otherId || !data) return null
  const rows: { label: string; value(c: Column): string }[] = [
    { label: 'Preset', value: (c) => presetName(c.run.factory.modelPreset, saved) },
    { label: 'Status', value: (c) => statusLabel(c.run.status) },
    { label: 'Cost', value: (c) => (c.run.usage.costUsd !== undefined ? formatUsd(c.run.usage.costUsd) : 'not priced') },
    { label: 'Tokens', value: (c) => formatCount(tokensOf(c.run)) },
    { label: 'Time', value: (c) => formatDuration(runDurationMs(c.run, c.run.finishedAt ?? Date.now())) },
    { label: 'Steps run', value: (c) => String(c.run.stepRuns.filter((s) => s.status === 'succeeded').length) },
    { label: 'Rounds and repeats', value: (c) => String(roundsOf(c.run)) },
    { label: 'Score', value: (c) => scoreText(c.scores) }
  ]
  return (
    <section className="run-compare" aria-label="Comparison">
      <h3 className="run-details__title">Compared with the earlier run</h3>
      <table className="run-compare__table">
        <thead>
          <tr>
            <th scope="col"><span className="sr-only">What</span></th>
            <th scope="col">
              <button type="button" className="link-button" onClick={() => onOpenRun(data[0]!.run.id)}>Earlier run</button>
            </th>
            <th scope="col">This run</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <th scope="row">{r.label}</th>
              {data.map((c) => <td key={c.run.id}>{r.value(c)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="faint">Both started from commit {run.baseCommit?.slice(0, 7) ?? '?'} with the same task. Each works in its own copy of the project.</p>
    </section>
  )
}
