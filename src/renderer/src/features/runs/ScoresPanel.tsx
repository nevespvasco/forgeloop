import type { Run, ScoreRecord } from '@shared/domain'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { useAsync } from '@/lib/hooks'

const SKIPPED: Record<NonNullable<ScoreRecord['skipped']>, string> = {
  limit: 'not scored: a daily limit was reached',
  'no-output': 'not scored: no step answered',
  'no-answer': 'no score: the scorer did not give one of its labels',
  error: 'not scored: the scoring model could not be reached'
}

/**
 * The rubric scores of this run (ADR-0147). Only shown for a run a scorer sampled; read-only, and nothing here starts anything.
 * A score arrives a little after the run ends, so a run that just finished asks again once.
 */
export function ScoresPanel({ run }: { run: Run }) {
  const scored = (run.factory.scorers ?? []).some((s) => s.sampling > 0)
  const ended = run.status === 'succeeded'
  const { data, error } = useAsync(async () => {
    if (!scored || !ended) return [] as ScoreRecord[]
    const first = await api.scores.list({ runId: run.id })
    if (first.length > 0 || Date.now() - (run.finishedAt ?? 0) > 120_000) return first
    await new Promise((r) => setTimeout(r, 4_000))
    return api.scores.list({ runId: run.id })
  }, [run.id, run.status, scored])
  if (!scored || !ended || error || !data || data.length === 0) return null
  return (
    <section className="scores" aria-label="Scores">
      <h3 className="run-details__title">Scores</h3>
      <ul className="scores__list">
        {data.map((r) => (
          <li key={r.id} className="scores__item">
            <strong>{r.scorerName}</strong>
            {r.label ? (
              <>
                <Badge tone={r.passed ? 'success' : 'warning'}>{r.label}</Badge>
                <span className="faint">{Math.round((r.score ?? 0) * 100)}%</span>
                {r.reason ? <span className="muted">{r.reason}</span> : null}
              </>
            ) : (
              <span className="faint">{r.skipped ? SKIPPED[r.skipped] : 'no score'}</span>
            )}
          </li>
        ))}
      </ul>
      <p className="faint">A score is a hint from a cheap model reading this run against your rubric. Nothing starts or changes because of it.</p>
    </section>
  )
}
