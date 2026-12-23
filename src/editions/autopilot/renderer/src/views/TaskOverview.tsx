import { useState } from 'react'
import { Badge, RunTimeline, SegmentedControl, TextArea, type TimelineStep } from 'aifactory-ui'
import type { Run, RunEvent } from '@shared/domain'
import { VERIFICATION_LABEL } from '@shared/verification'
import { formatMs, formatTokens, type TaskReport } from '@autopilot/shared/report'
import { TASK_SIZES, type TaskRow } from '@autopilot/shared/types'
import { api } from '../api'
import { Button, ErrorNote, Row, Section } from '../components/ui'
import { errorText, type Loadable } from '../hooks'
import type { Route } from '../lib/route'
import type { OrchestrationStatus, StageLine } from '../lib/work'
import { TaskAppControl } from './TaskAppControl'

const isLive = (row: TaskRow): boolean => row.phase === 'working'
const isStopped = (row: TaskRow): boolean => row.phase === 'paused' || row.phase === 'blocked'

const STEP: Record<OrchestrationStatus, TimelineStep['status']> = { done: 'succeeded', running: 'running', failed: 'failed', needs: 'waiting', queued: 'pending' }
const WORD: Record<OrchestrationStatus, string | undefined> = { done: undefined, running: 'Running', failed: 'Failed', needs: 'Needs you', queued: undefined }
const toStep = (s: StageLine): TimelineStep => ({ id: s.id, title: s.title, status: STEP[s.status], statusText: WORD[s.status], ...(s.note ? { note: s.note } : {}), ...(s.facts.length ? { meta: s.facts.join(' · ') } : {}), ...(s.children.length ? { children: s.children.map(toStep) } : {}) })

/** The steps of the task as a list, then the ways to follow it and to change its course. */
export function TaskOverview({ row, run, report, events, stages, paused, go, onChanged }: { row: TaskRow; run: Run | undefined; report: TaskReport | undefined; events: Loadable<RunEvent[]>; stages: StageLine[]; paused: boolean; go(route: Route): void; onChanged(): void }) {
  const following = isLive(row) || isStopped(row)
  return (
    <>
      {following ? <HeadsUp row={row} events={events.data ?? []} /> : null}
      <Section title="Steps">
        <div className="ap-panel__body"><RunTimeline steps={stages.map(toStep)} labels={{ steps: 'Steps of this task', status: { pending: 'Not started', running: 'Running', waiting: 'Needs you', succeeded: 'Done', failed: 'Failed', skipped: 'Skipped', cancelled: 'Stopped' } }} /></div>
      </Section>
      {following ? <WriteToTask row={row} run={run} events={events} paused={paused} onChanged={onChanged} /> : null}
      {isStopped(row) && report ? <Rounds report={report} run={run} /> : null}
      {isStopped(row) && events.error ? <ErrorNote title="Could not read the history of this run" onRetry={() => void events.reload()}>{events.error}</ErrorNote> : null}
      {row.runId && !row.worktreeRemoved && row.phase !== 'merged' && row.phase !== 'promoted' ? <TaskAppControl row={row} go={go} /> : null}
      {following || row.phase === 'queued' ? <Size row={row} onChanged={onChanged} /> : null}
    </>
  )
}

const MUTE_KEY = 'ap.task.muteNotices'
const readMuted = (): Record<string, boolean> => {
  try {
    return JSON.parse(window.localStorage.getItem(MUTE_KEY) ?? '{}') as Record<string, boolean>
  } catch {
    return {}
  }
}

/** How much the task has used so far. It can be hidden for one task, on this machine only: it is still recorded, it just stops asking for attention. */
function HeadsUp({ row, events }: { row: TaskRow; events: readonly RunEvent[] }) {
  const key = `${row.projectId}/${row.taskId}`
  const [muted, setMuted] = useState(() => readMuted()[key] === true)
  const notice = [...events].reverse().find((e): e is Extract<RunEvent, { type: 'run.notice' }> => e.type === 'run.notice')
  if (!notice) return null
  const set = (value: boolean): void => {
    setMuted(value)
    try {
      const all = readMuted()
      if (value) all[key] = true
      else delete all[key]
      window.localStorage.setItem(MUTE_KEY, JSON.stringify(all))
    } catch {
      /* a blocked store only means the choice is not kept */
    }
  }
  return (
    <div className="ap-panel">
      <Row label={muted ? 'Heads-ups are hidden for this task' : 'Heads-up'} hint={muted ? undefined : notice.message}><Button onClick={() => set(!muted)}>{muted ? 'Show heads-ups' : 'Hide for this task'}</Button></Row>
    </div>
  )
}

/** A note to the task: its next step reads it while it works, and it goes with the resume when it is stopped. */
function WriteToTask({ row, run, events, paused, onChanged }: { row: TaskRow; run: Run | undefined; events: Loadable<RunEvent[]>; paused: boolean; onChanged(): void }) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const live = isLive(row)
  const off = !live && paused
  const messages = (events.data ?? []).filter((e): e is Extract<RunEvent, { type: 'run.steer' }> => e.type === 'run.steer')
  const send = async (): Promise<void> => {
    if (!text.trim() || sending || off) return
    setSending(true)
    try {
      await api.work.steerTask(row.projectId, row.taskId, text)
      setText('')
      setProblem(undefined)
      await events.reload()
      onChanged()
    } catch (error) {
      setProblem(errorText(error))
    } finally {
      setSending(false)
    }
  }
  const readBy = (path: string | undefined): string => run?.stepRuns.find((s) => s.path === path)?.title ?? 'a step'
  return (
    <Section title="Write to this task" hint={live ? 'The next step reads it once, as a note from you. It does not change the task and cannot skip a check.' : 'The task goes on from where it stopped, with your message.'}>
      <div className="ap-panel__body">
        {messages.length ? (
          <ul className="ap-messages" aria-label="Messages sent to this task">
            {messages.map((m, i) => (
              <li key={`${i}-${m.state}`}>
                <span>{m.text}</span>
                <span className="ap-muted">{m.state === 'applied' ? `Read by ${readBy(m.path)}` : 'Not read yet'}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <TextArea
          label="Message"
          hideLabel
          minRows={2}
          maxLength={2000}
          value={text}
          onValueChange={setText}
          placeholder={live ? 'For example: skip the carousel for now and use the existing http client.' : 'For example: leave the animations out, they are not what is failing.'}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void send()
          }}
        />
        {problem ? <ErrorNote>{problem}</ErrorNote> : null}
        <div className="ap-actions ap-actions--end">
          {off ? <span className="ap-muted">Resume autonomy first.</span> : null}
          <Button loading={sending} disabled={!text.trim() || off} onClick={() => void send()}>{live ? 'Send' : 'Send and resume'}</Button>
        </div>
      </div>
    </Section>
  )
}

/** Round by round, what the checks said before the task stopped. Rounds with no verdict kept say nothing, so they are not drawn. */
function Rounds({ report, run }: { report: TaskReport; run: Run | undefined }) {
  const loops = report.loops.filter((l) => l.rounds.some((r) => r.failing !== null))
  // The engine's own line is the reason at the top of the page already.
  const notes = report.notes.filter((n) => n !== run?.error)
  if (loops.length === 0 && notes.length === 0) return null
  return (
    <Section title="What was tried" hint={`${formatTokens(report.totalTokens)} tokens in ${formatMs(report.totalMs)}.`}>
      {notes.length ? <ul className="ap-notes">{notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
      {loops.map((loop) => (
        <div className="ap-scroll" key={loop.loop}>
          <table className="ap-table">
            <caption className="sr-only">{loop.loop === 'verify' ? 'Rounds of checks' : 'Rounds of building'}</caption>
            <thead>
              <tr><th scope="col">Round</th><th scope="col">What failed</th><th scope="col" className="ap-num">Tokens</th><th scope="col" className="ap-num">Time</th></tr>
            </thead>
            <tbody>
              {loop.rounds.map((r) => (
                <tr key={r.round}>
                  <td>{r.round}</td>
                  <td>
                    {r.failing === null ? <span className="ap-muted">Not kept</span> : r.failing.length === 0 ? <Badge variant="success">All passed</Badge> : r.failing.map((c) => VERIFICATION_LABEL[c]).join(', ')}
                    {r.findings ? <ul className="ap-findings" aria-label={`What the checks said in round ${r.round}`}>{r.findings.map((f, n) => <li key={n}>{f}</li>)}</ul> : null}
                  </td>
                  <td className="ap-num">{formatTokens(r.tokens)}</td>
                  <td className="ap-num">{r.ms ? formatMs(r.ms) : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </Section>
  )
}

function Size({ row, onChanged }: { row: TaskRow; onChanged(): void }) {
  const [problem, setProblem] = useState<string | undefined>()
  const set = (size: string): void => {
    const next = TASK_SIZES.find((s) => s === size)
    if (!next || next === row.size) return
    api.work.setTaskSize(row.projectId, row.taskId, next).then(() => (setProblem(undefined), onChanged()), (e: unknown) => setProblem(errorText(e)))
  }
  return (
    <div className="ap-panel">
      <Row label="Size of the work" hint={`A bigger size means more rounds and slices, so it costs more. ${isLive(row) ? 'A run under way keeps the plan it was made with.' : 'It is used when the task starts from the beginning.'}`}>
        <SegmentedControl aria-label="Size of the work" size="sm" value={row.size ?? ''} onValueChange={set} disabled={isLive(row)} options={TASK_SIZES.map((s) => ({ value: s, label: s }))} />
      </Row>
      {problem ? <div className="ap-panel__body"><ErrorNote>{problem}</ErrorNote></div> : null}
    </div>
  )
}
