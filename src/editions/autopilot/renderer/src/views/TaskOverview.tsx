import { useState } from 'react'
import { Badge, Disclosure, SegmentedControl, TextArea } from 'aifactory-ui'
import type { Run, RunEvent } from '@shared/domain'
import { VERIFICATION_LABEL } from '@shared/verification'
import { formatMs, formatTokens, type TaskReport } from '@autopilot/shared/report'
import { TASK_SIZES, type TaskRow } from '@autopilot/shared/types'
import type { Evidence } from '@autopilot/shared/evidence'
import { api } from '../api'
import { Button, ErrorNote, Row, Section } from '../components/ui'
import { errorText, type Loadable } from '../hooks'
import type { Route } from '../lib/route'
import { RISK_LABEL, takesMessage } from '../lib/work'
import { TaskAppControl } from './TaskAppControl'

const isLive = (row: TaskRow): boolean => row.phase === 'working'
const isStopped = (row: TaskRow): boolean => row.phase === 'paused' || row.phase === 'blocked'

/** What was checked and tried, then the ways to follow the task and to change its course. Its steps are in the drawing above. */
export function TaskOverview({ row, run, report, events, paused, go, onChanged }: { row: TaskRow; run: Run | undefined; report: TaskReport | undefined; events: Loadable<RunEvent[]>; paused: boolean; go(route: Route): void; onChanged(): void }) {
  const following = isLive(row) || isStopped(row)
  // Why it stopped comes before what was checked on the last commit.
  const failedFirst = isStopped(row)
  const evidence = row.evidence?.[row.evidence.length - 1]
  const held = row.needsPerson?.length ? run?.stepRuns.flatMap((s) => s.loopEnd?.held ?? []) : undefined
  const checked = evidence || held?.length ? <Checked evidence={evidence} held={held ?? []} /> : null
  const rounds = following && report ? <Rounds report={report} run={run} live={isLive(row)} /> : null
  return (
    <div className="ap-columns">
      <div className="ap-columns__main">
      {following ? <HeadsUp row={row} events={events.data ?? []} /> : null}
      {failedFirst ? rounds : checked}
      {failedFirst ? checked : rounds}
      {isStopped(row) && events.error ? <ErrorNote title="Could not read the history of this run" onRetry={() => void events.reload()}>{events.error}</ErrorNote> : null}
      </div>
      <div className="ap-columns__side">
      {takesMessage(row) ? <WriteToTask row={row} run={run} events={events} paused={paused} onChanged={onChanged} /> : null}
      {row.runId && !row.worktreeRemoved && row.phase !== 'merged' && row.phase !== 'promoted' ? <TaskAppControl row={row} go={go} /> : null}
      {following || row.phase === 'queued' ? <Size row={row} onChanged={onChanged} /> : null}
      </div>
    </div>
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
    <Section title="Write to this task" hint={live ? 'The next step reads it once, as a note from you. It does not change the task and cannot skip a check.' : row.pullRequest ? 'The next fix of the pull request reads it once. If the checks pass first, the task waits for you instead of merging.' : 'The task goes on, and the step that does the work reads your message.'}>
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

/** What the app recorded about the change, from its own checks and never from what a model said of itself (ADR-0105): the ground for a decision on the pull request. */
function Checked({ evidence, held }: { evidence: Evidence | undefined; held: readonly { category: keyof typeof VERIFICATION_LABEL; findings: string[] }[] }) {
  const names = (list: Evidence['passed']): string => list.map((c) => VERIFICATION_LABEL[c]).join(', ')
  return (
    <Section title="What was checked" hint={evidence ? `Recorded for commit ${evidence.sha.slice(0, 7)}.` : undefined}>
      {held.map((h) => (
        <div className="ap-item" data-stack key={h.category}>
          <div className="ap-item__text">
            <span className="ap-item__label">{VERIFICATION_LABEL[h.category]} did not agree</span>
            <ul className="ap-findings">{h.findings.map((f, i) => <li key={i}>{f}</li>)}</ul>
          </div>
        </div>
      ))}
      {evidence ? (
        <dl className="ap-checked">
          {evidence.failed.length ? <div><dt>Did not pass</dt><dd>{names(evidence.failed)}</dd></div> : null}
          {evidence.passed.length ? <div><dt>Passed</dt><dd>{names(evidence.passed)}</dd></div> : null}
          <div><dt>Risk</dt><dd>{RISK_LABEL[evidence.risk]}{evidence.riskReasons.length ? <span className="ap-item__hint">{evidence.riskReasons.join(' · ')}</span> : null}</dd></div>
          {evidence.warnings.length ? <div><dt>Warnings</dt><dd><ul className="ap-findings">{evidence.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></dd></div> : null}
        </dl>
      ) : null}
      {evidence?.paths.length ? (
        <Disclosure className="ap-disclosure" summary={evidence.paths.length === 1 ? '1 file changed' : `${evidence.paths.length} files changed`}>
          <ul className="ap-files">{evidence.paths.map((p) => <li key={p}>{p}</li>)}</ul>
        </Disclosure>
      ) : null}
    </Section>
  )
}

/** Round by round, what the checks said before the task stopped. Rounds with no verdict kept say nothing, so they are not drawn. */
function Rounds({ report, run, live }: { report: TaskReport; run: Run | undefined; live: boolean }) {
  const loops = report.loops.filter((l) => l.rounds.some((r) => r.failing !== null))
  // The engine's own line is the reason at the top of the page already, unless a plainer one stands there.
  const notes = live ? [] : report.notes.filter((n) => report.stop !== undefined || n !== run?.error)
  if (loops.length === 0 && notes.length === 0) return null
  return (
    <Section title={live ? 'Rounds so far' : 'What was tried'} hint={`${formatTokens(report.totalTokens)} tokens in ${formatMs(report.totalMs)}.`}>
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
