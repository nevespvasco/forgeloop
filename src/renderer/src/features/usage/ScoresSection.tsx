import { useMemo } from 'react'
import type { ScoreRecord } from '@shared/domain'
import { scoreAverage } from '@shared/scoring-helpers'
import { api } from '@/api'
import { useAsync } from '@/lib/hooks'

interface Row {
  key: string
  factoryName: string
  scorerName: string
  preset: string
  count: number
  mean?: number
  passRate?: number
}

/** Rows of scores by factory, scorer and preset, newest factories first. Pure so it can be tested. */
export function scoreRows(records: readonly ScoreRecord[], since: number): Row[] {
  const groups = new Map<string, ScoreRecord[]>()
  for (const r of records) {
    if (r.at < since) continue
    const key = `${r.factoryId}\u0000${r.scorerId}\u0000${r.preset ?? ''}`
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  return [...groups.entries()]
    .map(([key, list]) => {
      const first = list[0] as ScoreRecord
      return { key, factoryName: first.factoryName, scorerName: first.scorerName, preset: first.preset ?? 'balanced', ...scoreAverage(list) }
    })
    .sort((a, b) => a.factoryName.localeCompare(b.factoryName) || a.scorerName.localeCompare(b.scorerName))
}

const percent = (n: number | undefined): string => (n === undefined ? '–' : `${Math.round(n * 100)}%`)

/** The average rubric score per factory, scorer and model preset over the chosen period (ADR-0147). Hidden when nothing was scored. */
export function ScoresSection({ since, tick }: { since: number; tick: unknown }) {
  const { data, error } = useAsync(() => api.scores.list({ limit: 2000 }), [tick])
  const rows = useMemo(() => (data ? scoreRows(data, since) : []), [data, since])
  if (error || rows.length === 0) return null
  return (
    <section className="usage__section" aria-label="Scores">
      <div className="usage__section-head">
        <h2>Scores</h2>
      </div>
      <div className="usage-scores-scroll"><table className="usage-scores">
        <thead>
          <tr>
            <th scope="col">Factory</th>
            <th scope="col">Scorer</th>
            <th scope="col">Preset</th>
            <th scope="col">Scored runs</th>
            <th scope="col">Average</th>
            <th scope="col">Passed</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>{r.factoryName}</td>
              <td>{r.scorerName}</td>
              <td>{r.preset}</td>
              <td>{r.count}</td>
              <td>{percent(r.mean)}</td>
              <td>{percent(r.passRate)}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
      <p className="faint usage__note">Scores are hints from a cheap model reading a share of the runs against each factory’s rubric. Their cost is in the totals above.</p>
    </section>
  )
}
