import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AutopilotConfigView, AutopilotStatus, NotionBoardInfo, NotionUser } from '@shared/autopilot'
import type { Factory, Project } from '@shared/domain'
import { workItemLabel } from '@shared/work'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { ErrorState } from '@/components/EmptyState'
import { Field, NumberField, Switch } from '@/components/Fields'
import { Skeleton } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { AUTOPILOT_STATE, filterComplete } from '@/lib/autopilot'
import { formatRelative } from '@/lib/format'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'

const EMPTY: AutopilotConfigView = { enabled: false, source: 'notion', intervalMinutes: 30 }

/**
 * Project autopilot (ADR-0085): the person says who they are in the board, which statuses mean “ready” and which reviewed
 * factory does the work. Switching it on asks first, because it lets a model act unattended on text anyone can write in a task.
 */
export function AutopilotPanel({ project, factories }: { project: Project; factories: Factory[] }) {
  const [status, setStatus] = useState<AutopilotStatus>()
  const [error, setError] = useState<string>()
  const [people, setPeople] = useState<NotionUser[]>()
  const [board, setBoard] = useState<NotionBoardInfo>()
  const [boardError, setBoardError] = useState<string>()
  const [draft, setDraft] = useState<AutopilotConfigView>(EMPTY)
  const [busy, setBusy] = useState<string>()

  const load = useCallback(async () => {
    setError(undefined)
    try {
      const next = await api.autopilot.status(project.id)
      setStatus(next)
      setDraft(next.config)
    } catch (e) {
      setError(errorMessage(e))
    }
  }, [project.id])
  useEffect(() => void load(), [load])

  // The board and its people are only read when someone is setting the filter up.
  const loadBoard = useCallback(async () => {
    setBoardError(undefined)
    try {
      const [users, info] = await Promise.all([api.autopilot.users(), api.autopilot.board()])
      setPeople(users)
      setBoard(info)
    } catch (e) {
      setBoardError(errorMessage(e))
    }
  }, [])
  useEffect(() => {
    if (!status?.config.enabled) void loadBoard()
  }, [status?.config.enabled, loadBoard])

  const mine = useMemo(() => factories.filter((f) => f.projectId === project.id && f.archivedAt === undefined), [factories, project.id])
  const statusProp = board?.statuses.find((s) => s.name === draft.notion?.statusProperty)
  const setNotion = (patch: Partial<NonNullable<AutopilotConfigView['notion']>>): void =>
    setDraft((d) => ({ ...d, notion: { assigneeProperty: '', assigneeUserId: '', statusProperty: '', readyValues: [], ...d.notion, ...patch } }))

  const run = async (name: string, action: () => Promise<AutopilotStatus>, done?: string): Promise<void> => {
    setBusy(name)
    try {
      const next = await action()
      setStatus(next)
      setDraft(next.config)
      if (done) toast.success(done)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(undefined)
    }
  }

  const enable = async (): Promise<void> => {
    const ok = await confirm({
      title: 'Let autopilot work on its own?',
      message:
        'Autopilot starts runs for your assigned tasks without asking, answers their questions with suggested answers, and pushes fixes for failing checks without a dialog. ' +
        'It never merges. The text of a task is written by people and can try to steer the model, so only point autopilot at a board you trust. ' +
        'The factory you chose keeps its own limits (budget, allowed commands); pausing autonomy stops everything at once.',
      confirmLabel: 'Switch on'
    })
    if (ok) await run('save', () => api.autopilot.configure(project.id, { ...draft, enabled: true }), 'Autopilot is on')
  }

  if (error) return <ErrorState compact title="Could not read autopilot" message={error} onRetry={() => void load()} />
  if (!status) return <Skeleton height={120} />

  const on = status.config.enabled
  const changed = JSON.stringify(draft) !== JSON.stringify(status.config)

  return (
    <div className="autopilot" aria-busy={busy !== undefined}>
      <p className="field__hint">Takes the tasks assigned to you on a Notion board, implements each with the factory below, checks it by category until everything passes, opens a pull request and follows its checks. It never merges.</p>

      {on ? (
        <p role="status" className="field__hint">
          {status.paused ? 'Autonomy is paused: nothing starts.' : status.nextCheckAt ? `Next look at the board ${formatRelative(status.nextCheckAt)}.` : 'On.'}
          {status.lastError ? ` Last check failed: ${status.lastError}` : ''}
        </p>
      ) : null}

      {boardError ? <p className="field__hint" role="alert">Could not read the board: {boardError}</p> : null}

      <Field label="Who you are on the board">
        {(id) => (
          <select id={id} className="input" disabled={on} value={draft.notion?.assigneeUserId ?? ''} onChange={(e) => setNotion({ assigneeUserId: e.target.value })}>
            <option value="">Choose yourself…</option>
            {(people ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}{u.email ? ` · ${u.email}` : ''}</option>)}
          </select>
        )}
      </Field>
      <Field label="Assignee property">
        {(id) => (
          <select id={id} className="input" disabled={on} value={draft.notion?.assigneeProperty ?? ''} onChange={(e) => setNotion({ assigneeProperty: e.target.value })}>
            <option value="">Choose…</option>
            {(board?.people ?? []).map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        )}
      </Field>
      <Field label="Status property">
        {(id) => (
          <select id={id} className="input" disabled={on} value={draft.notion?.statusProperty ?? ''} onChange={(e) => setNotion({ statusProperty: e.target.value, readyValues: [] })}>
            <option value="">Choose…</option>
            {(board?.statuses ?? []).map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
          </select>
        )}
      </Field>
      <fieldset className="field" disabled={on || !statusProp}>
        <legend className="field__label">Ready when the status is</legend>
        <div className="row row--wrap">
          {(statusProp?.options ?? []).map((value) => {
            const checked = draft.notion?.readyValues.includes(value) ?? false
            return (
              <label key={value} className="row">
                <input type="checkbox" checked={checked} onChange={() => setNotion({ readyValues: checked ? (draft.notion?.readyValues ?? []).filter((v) => v !== value) : [...(draft.notion?.readyValues ?? []), value] })} />
                <span>{value}</span>
              </label>
            )
          })}
        </div>
      </fieldset>
      <Field label="Factory that does the work" hint="Review it first: its trust, autonomy and checks are what autopilot runs under. The Autopilot template is a starting point.">
        {(id) => (
          <select id={id} className="input" disabled={on} value={draft.factoryId ?? ''} onChange={(e) => setDraft((d) => ({ ...d, factoryId: e.target.value || undefined }))}>
            <option value="">Choose a factory…</option>
            {mine.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        )}
      </Field>
      <Field label="Look at the board every (minutes)" hint="At least 15, and only while the app is open.">
        {(id) => <NumberField id={id} value={draft.intervalMinutes} min={15} max={1440} onCommit={(n) => setDraft((d) => ({ ...d, intervalMinutes: n }))} />}
      </Field>

      {status.issues.length > 0 ? (
        <ul className="field__hint" aria-label="What stops autopilot from running">
          {status.issues.map((i) => <li key={i}>{i}</li>)}
        </ul>
      ) : null}

      <div className="row row--wrap">
        {on ? (
          <>
            <Button icon="refresh" loading={busy === 'check'} disabled={status.paused} onClick={() => void run('check', () => api.autopilot.checkNow(project.id))}>Check now</Button>
            <Button loading={busy === 'save'} onClick={() => void run('save', () => api.autopilot.configure(project.id, { ...status.config, enabled: false }), 'Autopilot is off')}>Switch off</Button>
          </>
        ) : (
          <>
            <Button loading={busy === 'save'} disabled={!changed} onClick={() => void run('save', () => api.autopilot.configure(project.id, draft), 'Saved')}>Save settings</Button>
            <Button variant="primary" disabled={!filterComplete(draft)} onClick={() => void enable()}>Switch on…</Button>
          </>
        )}
      </div>

      <h4 className="design__heading">Tasks</h4>
      {status.records.length === 0 ? (
        <p className="muted">No task has been taken yet.</p>
      ) : (
        <ul className="home-list">
          {status.records.map((r) => {
            const view = AUTOPILOT_STATE[r.state]
            return (
              <li key={`${r.ref.source}:${workItemLabel(r.ref)}`} className="home-list__row">
                <span className="truncate"><strong>{r.title}</strong>{r.reason ? <span className="muted"> · {r.reason}</span> : null}</span>
                <Badge tone={view.tone}>{view.label}</Badge>
                {r.state === 'running' || r.state === 'waiting-checks' ? null : (
                  <Button size="sm" loading={busy === `retry:${r.title}`} onClick={() => void run(`retry:${r.title}`, () => api.autopilot.retry(project.id, r.ref), 'It can be taken again')}>Try again</Button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
