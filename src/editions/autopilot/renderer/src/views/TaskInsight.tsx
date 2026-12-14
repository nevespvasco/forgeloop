import { useEffect, useMemo, useState } from 'react'
import { Badge, Button } from '@nevespvasco/dark-ui-kit'
import { MessageSquare, TriangleAlert } from 'lucide-react'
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
 * What a person needs to follow a task and step in: how much it has used (notices, never stops), why a task stopped (round by round),
 * and a box to write to it. A message to a working task is read by its next step; to a stopped one it goes with the resume.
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
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()

  const list = events.data ?? []
  const notice = [...list].reverse().find((e): e is Extract<RunEvent, { type: 'run.notice' }> => e.type === 'run.notice')
  const messages = list.filter((e): e is Extract<RunEvent, { type: 'run.steer' }> => e.type === 'run.steer')
  const report = useMemo(() => (run ? buildTaskReport(run, list) : undefined), [run, list])
  const showReport = report && stopped(row) && (report.loops.length > 0 || report.notes.length > 0)

  const send = async (): Promise<void> => {
    if (!text.trim()) return
    setSending(true)
    try {
      await api.work.steerTask(row.projectId, row.taskId, text)
      setText('')
      setProblem(undefined)
      await reload()
      onChanged()
    } catch (error) {
      setProblem(errorText(error))
    } finally {
      setSending(false)
    }
  }

  if (!live(row) && !stopped(row) && row.phase !== 'queued') return null
  return (
    <section className="ap-card ap-insight" aria-label="Follow and steer this task">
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
          <p className="ap-muted">
            {formatTokens(report.totalTokens)} tokens in {formatMs(report.totalMs)} in this run.
          </p>
          {report.notes.map((n) => (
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
                    <td>{r.failing === null ? <span className="ap-muted">not kept</span> : r.failing.length === 0 ? <Badge variant="success">all passed</Badge> : r.failing.map((c) => VERIFICATION_LABEL[c]).join(', ')}</td>
                    <td>{formatTokens(r.tokens)}</td>
                    <td>{r.ms ? formatMs(r.ms) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        </div>
      ) : null}

      {live(row) || stopped(row) ? (
      <div className="ap-insight__chat">
        <h2>
          <MessageSquare aria-hidden="true" /> Write to this task
        </h2>
        <p className="ap-muted">
          {live(row) ? 'The next step reads it once, as a note from you. It does not change the task and cannot skip a check.' : 'The task goes on from where it stopped, with your message.'}
        </p>
        {messages.length > 0 ? (
          <ul className="ap-insight__messages" aria-label="Messages sent to this task">
            {messages.map((m, i) => (
              <li key={`${i}-${m.state}`}>
                <Badge variant={m.state === 'applied' ? 'success' : 'neutral'}>{m.state === 'applied' ? `read by ${m.path ?? 'a step'}` : 'sent'}</Badge> {m.text}
              </li>
            ))}
          </ul>
        ) : null}
        <textarea
          className="ap-insight__box"
          aria-label="Message to the task"
          rows={3}
          value={text}
          maxLength={2000}
          placeholder={live(row) ? 'e.g. Skip the carousel for now and use the existing http client.' : 'e.g. Leave the animations out; they are not what is failing.'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void send()
          }}
        />
        <div className="ap-actions">
          <Button size="sm" variant="primary" loading={sending} disabled={!text.trim()} onClick={() => void send()}>
            {live(row) ? 'Send' : 'Send and resume'}
          </Button>
          <span className="ap-muted">Ctrl or Cmd + Enter</span>
        </div>
        {problem ? <p role="alert">{problem}</p> : null}
      </div>
      ) : null}
      {problem && !(live(row) || stopped(row)) ? <p role="alert">{problem}</p> : null}
    </section>
  )
}
