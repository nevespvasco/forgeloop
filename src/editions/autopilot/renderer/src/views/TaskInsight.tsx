import { useEffect, useMemo, useState } from 'react'
import { Badge, Button, Callout } from 'aifactory-ui'
import { TriangleAlert } from 'lucide-react'
import type { Run, RunEvent } from '@shared/domain'
import { VERIFICATION_LABEL } from '@shared/verification'
import { buildTaskReport, formatMs, formatTokens } from '@autopilot/shared/report'
import { TASK_SIZES, type TaskRow } from '@autopilot/shared/types'
import { api } from '../api'
import { errorText, useLoad } from '../hooks'

const MUTE_KEY = 'ap.task.muteNotices'

/** Per task, on this machine only: the notices are still recorded, they just stop asking for attention. */
function useMuted(key: string): [boolean, (v: boolean) => void] {
  const [muted, setMuted] = useState(() => {
    try {
      return (JSON.parse(window.localStorage.getItem(MUTE_KEY) ?? '{}') as Record<string, boolean>)[key] === true
    } catch {
      return false
    }
  })
  const set = (value: boolean): void => {
    setMuted(value)
    try {
      const all = JSON.parse(window.localStorage.getItem(MUTE_KEY) ?? '{}') as Record<string, boolean>
      if (value) all[key] = true
      else delete all[key]
      window.localStorage.setItem(MUTE_KEY, JSON.stringify(all))
    } catch {
      /* a blocked store only means the choice is not kept */
    }
  }
  return [muted, set]
}

const live = (row: TaskRow): boolean => row.phase === 'working'
const stopped = (row: TaskRow): boolean => row.phase === 'paused' || row.phase === 'blocked'

/**
 * What a person needs to follow a task: its size, how much it has used (notices, never stops) and why it stopped (round by round).
 * The box to write to it is `TaskChat`, a panel beside the canvas.
 */
export function TaskInsight({ row, run, onChanged }: { row: TaskRow; run: Run | null | undefined; onChanged(): void }) {
  const events = useLoad<RunEvent[]>(async () => (row.runId ? api.runs.events(row.runId) : []), [row.runId, row.phase, run?.status])
  const { reload } = events
  useEffect(() => {
    if (!live(row)) return
    const timer = setInterval(() => void reload(), 5000)
    return () => clearInterval(timer)
  }, [row, reload])
  const [muted, setMuted] = useMuted(`${row.projectId}/${row.taskId}`)
  const [problem, setProblem] = useState<string | undefined>()

  const list = events.data ?? []
  const notice = [...list].reverse().find((e): e is Extract<RunEvent, { type: 'run.notice' }> => e.type === 'run.notice')
  const report = useMemo(() => (run ? buildTaskReport(run, list) : undefined), [run, list])
  const showReport = report && stopped(row) && (report.loops.length > 0 || report.notes.length > 0)

  if (!live(row) && !stopped(row) && row.phase !== 'queued') return null
  return (
    <section className="ap-card ap-insight" aria-label="Follow this task">
      <div className="ap-row" role="group" aria-label="Size of the work">
        <span>
          Planned as <strong>{row.size ?? 'not sized yet'}</strong>. A bigger size means more rounds and slices, so it costs more.
        </span>
        {TASK_SIZES.map((size) => (
          <Button key={size} size="sm" variant={row.size === size ? 'primary' : 'ghost'} aria-pressed={row.size === size} disabled={row.size === size || live(row)} onClick={() => void api.work.setTaskSize(row.projectId, row.taskId, size).then(onChanged, (e) => setProblem(errorText(e)))}>
            {size}
          </Button>
        ))}
        <span className="ap-muted">{live(row) ? 'A run under way keeps the plan it was made with.' : 'Read when the task starts from the beginning.'}</span>
      </div>
      {notice && !muted ? (
        <p className="ap-insight__notice" role="status">
          <TriangleAlert aria-hidden="true" /> {notice.message}{' '}
          <Button size="sm" variant="ghost" onClick={() => setMuted(true)}>
            Stop showing heads-ups for this task
          </Button>
        </p>
      ) : null}
      {notice && muted ? (
        <p className="ap-muted">
          Heads-ups are hidden for this task.{' '}
          <Button size="sm" variant="ghost" onClick={() => setMuted(false)}>
            Show them
          </Button>
        </p>
      ) : null}

      {showReport ? (
        <div className="ap-insight__report">
          <h2>Why it is where it is</h2>
          {report.stop ? (
            <Callout tone="warning" title={report.stop.title}>
              {report.stop.next}
            </Callout>
          ) : null}
          <p className="ap-muted">
            {formatTokens(report.totalTokens)} tokens in {formatMs(report.totalMs)} in this run.
          </p>
          {/* The callout above already says why it stopped: the engine's own line is not repeated under it. */}
          {report.notes.filter((n) => !(report.stop && n === run?.error)).map((n) => (
            <p key={n} className="ap-insight__note">
              {n}
            </p>
          ))}
          {report.loops.map((loop) => (
            <table key={loop.loop} className="ap-insight__table">
              <caption>{loop.loop === 'verify' ? 'Verification rounds' : `Rounds of "${loop.loop}"`}</caption>
              <thead>
                <tr>
                  <th scope="col">Round</th>
                  <th scope="col">What failed</th>
                  <th scope="col">Tokens</th>
                  <th scope="col">Time</th>
                </tr>
              </thead>
              <tbody>
                {loop.rounds.map((r) => (
                  <tr key={r.round}>
                    <td>{r.round}</td>
                    <td>
                      {r.failing === null ? <span className="ap-muted">not kept</span> : r.failing.length === 0 ? <Badge variant="success">all passed</Badge> : r.failing.map((c) => VERIFICATION_LABEL[c]).join(', ')}
                      {r.findings ? (
                        <ul className="ap-insight__findings" aria-label={`What the checks said in round ${r.round}`}>
                          {r.findings.map((f, n) => (
                            <li key={n}>{f}</li>
                          ))}
                        </ul>
                      ) : null}
                    </td>
                    <td>{formatTokens(r.tokens)}</td>
                    <td>{r.ms ? formatMs(r.ms) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        </div>
      ) : null}

      {events.error && stopped(row) ? (
        <p role="alert">
          The history of this run could not be read: {events.error}{' '}
          <Button size="sm" variant="ghost" onClick={() => void reload()}>
            Try again
          </Button>
        </p>
      ) : null}
      {problem ? <p role="alert">{problem}</p> : null}
    </section>
  )
}
