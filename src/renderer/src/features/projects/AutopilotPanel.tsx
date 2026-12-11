import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AutopilotConfigView, AutopilotStatus, NotionBoardInfo, NotionUser } from '@shared/autopilot'
import type { Factory, Project } from '@shared/domain'
import { workItemLabel } from '@shared/work'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Checkbox } from '@/components/Checkbox'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { MetaRow } from '@/components/MetaRow'
import { Field, FieldGroup, NumberField, Select } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { ListRow } from '@/components/ListRow'
import { RelativeTime } from '@/components/RelativeTime'
import { SectionHeading } from '@/components/SectionHeading'
import { SkeletonBlock } from '@/components/Skeleton'
import { StatusLabel } from '@/components/StatusLabel'
import { errorMessage } from '@/lib/errors'
import { AUTOPILOT_STATE, filterComplete } from '@/lib/autopilot'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'

/** The options of a select, plus the saved value when the board has not been read (autopilot is on), so the select does not show something else. */
const withCurrent = (options: readonly string[], current: string | undefined): string[] => (current && !options.includes(current) ? [...options, current] : [...options])

/** Task records shown before “Show more”. */
const RECORD_LIMIT = 20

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
  const [showAll, setShowAll] = useState(false)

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
  if (!status) return <SkeletonBlock rows={5} label="Loading autopilot" />

  const on = status.config.enabled
  const changed = JSON.stringify(draft) !== JSON.stringify(status.config)

  return (
    <div className="autopilot" aria-busy={busy !== undefined}>
      {on ? (
        <div role="status">
          {status.paused ? (
            <StatusLabel tone="warning" icon="pause">Autonomy is paused: nothing starts.</StatusLabel>
          ) : status.nextCheckAt ? (
            <StatusLabel tone="success" icon="check">Next look at the board <RelativeTime at={status.nextCheckAt} live /></StatusLabel>
          ) : (
            <StatusLabel tone="success" icon="check">On.</StatusLabel>
          )}
        </div>
      ) : null}
      {on && status.lastError ? (
        <div className="callout callout--error" role="alert">
          <Icon name="alert" size={16} />
          <div className="callout__body">Last check failed: {status.lastError}</div>
        </div>
      ) : null}

      {boardError ? <ErrorState compact title="Could not read the board" message={boardError} onRetry={() => void loadBoard()} /> : null}

      <Field label="Who you are on the board">
        {(id) => (
          <Select id={id} disabled={on} value={draft.notion?.assigneeUserId ?? ''} onChange={(e) => setNotion({ assigneeUserId: e.target.value })}>
            <option value="">Choose yourself…</option>
            {(people ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}{u.email ? ` · ${u.email}` : ''}</option>)}
            {draft.notion?.assigneeUserId && !(people ?? []).some((u) => u.id === draft.notion?.assigneeUserId) ? <option value={draft.notion.assigneeUserId}>Saved person</option> : null}
          </Select>
        )}
      </Field>
      <Field label="Assignee property">
        {(id) => (
          <Select id={id} disabled={on} value={draft.notion?.assigneeProperty ?? ''} onChange={(e) => setNotion({ assigneeProperty: e.target.value })}>
            <option value="">Choose…</option>
            {withCurrent(board?.people ?? [], draft.notion?.assigneeProperty).map((p) => <option key={p} value={p}>{p}</option>)}
          </Select>
        )}
      </Field>
      <Field label="Status property">
        {(id) => (
          <Select id={id} disabled={on} value={draft.notion?.statusProperty ?? ''} onChange={(e) => setNotion({ statusProperty: e.target.value, readyValues: [] })}>
            <option value="">Choose…</option>
            {withCurrent((board?.statuses ?? []).map((s) => s.name), draft.notion?.statusProperty).map((name) => <option key={name} value={name}>{name}</option>)}
          </Select>
        )}
      </Field>
      <FieldGroup legend="Ready when the status is">
        {on ? (
          <MetaRow tone="muted" items={draft.notion?.readyValues.length ? draft.notion.readyValues : ['None chosen']} />
        ) : (statusProp?.options ?? []).length === 0 ? (
          <EmptyState inline title="Choose a status property first." />
        ) : (
          <div className="autopilot__options">
            {(statusProp?.options ?? []).map((value) => {
              const checked = draft.notion?.readyValues.includes(value) ?? false
              return (
                <Checkbox
                  key={value}
                  label={value}
                  checked={checked}
                  onChange={() => setNotion({ readyValues: checked ? (draft.notion?.readyValues ?? []).filter((v) => v !== value) : [...(draft.notion?.readyValues ?? []), value] })}
                />
              )
            })}
          </div>
        )}
      </FieldGroup>
      <Field label="Factory that does the work" hint="Review it first: its trust, autonomy and checks are what autopilot runs under. The Autopilot template is a starting point.">
        {(id) => (
          <Select id={id} disabled={on} value={draft.factoryId ?? ''} onChange={(e) => setDraft((d) => ({ ...d, factoryId: e.target.value || undefined }))}>
            <option value="">Choose a factory…</option>
            {mine.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </Select>
        )}
      </Field>
      <Field label="Look at the board every (minutes)" hint="At least 15, and only while the app is open.">
        {(id) => <NumberField id={id} value={draft.intervalMinutes} min={15} max={1440} onCommit={(n) => setDraft((d) => ({ ...d, intervalMinutes: n }))} />}
      </Field>

      {status.issues.length > 0 ? (
        <div className="callout callout--warning" role="status">
          <Icon name="alert" size={16} />
          <div className="callout__body">
            <ul className="autopilot__issues" aria-label="What stops autopilot from running">
              {status.issues.map((i) => <li key={i}>{i}</li>)}
            </ul>
          </div>
        </div>
      ) : null}

      <div className="autopilot__actions">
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

      <SectionHeading as="h3" size="sub" count={status.records.length}>Tasks</SectionHeading>
      {status.records.length === 0 ? (
        <EmptyState inline title="No task has been taken yet." />
      ) : (
        <>
          <ul className="autopilot__records" aria-label="Tasks autopilot has taken">
            {(showAll ? status.records : status.records.slice(0, RECORD_LIMIT)).map((r) => {
              const view = AUTOPILOT_STATE[r.state]
              return (
                <ListRow
                  key={`${r.ref.source}:${workItemLabel(r.ref)}`}
                  title={<span className="truncate">{r.title}</span>}
                  meta={r.reason}
                  trailing={
                    <>
                      <Badge tone={view.tone}>{view.label}</Badge>
                      {r.state === 'running' || r.state === 'waiting-checks' ? null : (
                        <Button size="sm" loading={busy === `retry:${r.title}`} onClick={() => void run(`retry:${r.title}`, () => api.autopilot.retry(project.id, r.ref), 'It can be taken again')}>Try again</Button>
                      )}
                    </>
                  }
                />
              )
            })}
          </ul>
          {status.records.length > RECORD_LIMIT ? (
            <Button variant="link" aria-expanded={showAll} onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'Show fewer' : `Show ${status.records.length - RECORD_LIMIT} more`}
            </Button>
          ) : null}
        </>
      )}
    </div>
  )
}
