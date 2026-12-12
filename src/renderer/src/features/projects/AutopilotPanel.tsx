import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AutopilotConfigView, AutopilotStatus, NotionBoardInfo, NotionUser, ObsidianVaultInfo } from '@shared/autopilot'
import type { Factory, Project } from '@shared/domain'
import { workItemLabel } from '@shared/work'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { ErrorState } from '@/components/EmptyState'
import { Checkbox } from '@/components/Checkbox'
import { Field, NumberField, Select, TextInput } from '@/components/Fields'
import { DataTable, type DataTableColumn } from '@nevespvasco/dark-ui-kit'
import { Skeleton } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { AUTOPILOT_STATE, filterComplete } from '@/lib/autopilot'
import { formatFromNow } from '@/lib/format'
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
  const [vault, setVault] = useState<ObsidianVaultInfo>()
  const [vaultError, setVaultError] = useState<string>()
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
  const source = draft.source
  useEffect(() => {
    if (!status?.config.enabled && source === 'notion') void loadBoard()
  }, [status?.config.enabled, source, loadBoard])

  // A vault is only read (locally) while someone is setting the filter up.
  const hasVault = Boolean(project.obsidianVaultId)
  useEffect(() => {
    if (status?.config.enabled || source !== 'obsidian' || !hasVault) return
    setVaultError(undefined)
    api.autopilot.vault(project.id).then(setVault, (e) => setVaultError(errorMessage(e)))
  }, [status?.config.enabled, source, hasVault, project.id])

  const mine = useMemo(() => factories.filter((f) => f.projectId === project.id && f.archivedAt === undefined), [factories, project.id])
  const statusProp = board?.statuses.find((s) => s.name === draft.notion?.statusProperty)
  const setNotion = (patch: Partial<NonNullable<AutopilotConfigView['notion']>>): void =>
    setDraft((d) => ({ ...d, notion: { assigneeProperty: '', assigneeUserId: '', statusProperty: '', readyValues: [], ...d.notion, ...patch } }))

  const setObsidian = (patch: Partial<NonNullable<AutopilotConfigView['obsidian']>>): void =>
    setDraft((d) => ({
      ...d,
      obsidian: { vaultId: project.obsidianVaultId ?? '', folder: '', statusField: 'status', readyValues: [], assigneeField: '', assigneeValue: '', ...d.obsidian, ...patch }
    }))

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
  const taskColumns: DataTableColumn<(typeof status.records)[number]>[] = [
    {
      id: 'task',
      header: 'Task',
      cell: (r) => (
        <span className="truncate"><strong>{r.title}</strong>{r.reason ? <span className="muted"> · {r.reason}</span> : null}</span>
      )
    },
    { id: 'state', header: 'State', width: '9rem', cell: (r) => <Badge tone={AUTOPILOT_STATE[r.state].tone}>{AUTOPILOT_STATE[r.state].label}</Badge> },
    {
      id: 'retry',
      header: <span className="sr-only">Actions</span>,
      width: '7rem',
      cell: (r) =>
        r.state === 'running' || r.state === 'waiting-checks' ? null : (
          <Button size="sm" loading={busy === `retry:${r.title}`} onClick={() => void run(`retry:${r.title}`, () => api.autopilot.retry(project.id, r.ref), 'It can be taken again')}>Try again</Button>
        )
    }
  ]
  const changed = JSON.stringify(draft) !== JSON.stringify(status.config)

  return (
    <div className="autopilot" aria-busy={busy !== undefined}>
      <p className="field__hint">Takes the tasks assigned to you on a {draft.source === 'obsidian' ? 'folder of notes in your Obsidian vault' : 'Notion board'}, implements each with the factory below, checks it by category until everything passes, opens a pull request and follows its checks. It never merges.</p>

      {on ? (
        <p role="status" className="field__hint">
          {status.paused ? 'Autonomy is paused: nothing starts.' : status.nextCheckAt ? `Next look at the board ${formatFromNow(status.nextCheckAt)}.` : 'On.'}
          {status.lastError ? ` Last check failed: ${status.lastError}` : ''}
        </p>
      ) : null}

      <Field label="Where the tasks are">
        {(id) => (
          <Select id={id} disabled={on} value={draft.source} onChange={(e) => setDraft((d) => ({ ...d, source: e.target.value === 'obsidian' ? 'obsidian' : 'notion' }))}>
            <option value="notion">A Notion board</option>
            <option value="obsidian">Notes in an Obsidian vault</option>
          </Select>
        )}
      </Field>

      {draft.source === 'obsidian' ? (
        <ObsidianIntakeFields
          disabled={on}
          hasVault={hasVault}
          vault={vault}
          error={vaultError}
          value={draft.obsidian}
          onChange={setObsidian}
        />
      ) : (
        <>
      {boardError ? <p className="field__hint" role="alert">Could not read the board: {boardError}</p> : null}

      <div className="form-row">
      <Field label="Who you are on the board">
        {(id) => (
          <Select id={id} disabled={on} value={draft.notion?.assigneeUserId ?? ''} onChange={(e) => setNotion({ assigneeUserId: e.target.value })}>
            <option value="">Choose yourself…</option>
            {(people ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}{u.email ? ` · ${u.email}` : ''}</option>)}
          </Select>
        )}
      </Field>
      <Field label="Assignee property">
        {(id) => (
          <Select id={id} disabled={on} value={draft.notion?.assigneeProperty ?? ''} onChange={(e) => setNotion({ assigneeProperty: e.target.value })}>
            <option value="">Choose…</option>
            {(board?.people ?? []).map((p) => <option key={p} value={p}>{p}</option>)}
          </Select>
        )}
      </Field>
      <Field label="Status property">
        {(id) => (
          <Select id={id} disabled={on} value={draft.notion?.statusProperty ?? ''} onChange={(e) => setNotion({ statusProperty: e.target.value, readyValues: [] })}>
            <option value="">Choose…</option>
            {(board?.statuses ?? []).map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
          </Select>
        )}
      </Field>
      </div>
      <div className="field" role="group" aria-labelledby="autopilot-ready">
        <span id="autopilot-ready" className="field__label">Ready when the status is</span>
        <div className="row row--wrap">
          {(statusProp?.options ?? []).map((value) => {
            const checked = draft.notion?.readyValues.includes(value) ?? false
            return (
              <label key={value} className="row">
                <Checkbox checked={checked} disabled={on || !statusProp} onChange={() => setNotion({ readyValues: checked ? (draft.notion?.readyValues ?? []).filter((v) => v !== value) : [...(draft.notion?.readyValues ?? []), value] })} />
                <span>{value}</span>
              </label>
            )
          })}
        </div>
      </div>
        </>
      )}

      <div className="form-row">
      <Field label="Factory that does the work" hint="Review it first: its trust, autonomy and checks are what autopilot runs under. The Autopilot template is a starting point.">
        {(id) => (
          <Select id={id} disabled={on} value={draft.factoryId ?? ''} onChange={(e) => setDraft((d) => ({ ...d, factoryId: e.target.value || undefined }))}>
            <option value="">Choose a factory…</option>
            {mine.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </Select>
        )}
      </Field>
      <Field label="Look for tasks every (minutes)" hint="At least 15, and only while the app is open.">
        {(id) => <NumberField id={id} value={draft.intervalMinutes} min={15} max={1440} onCommit={(n) => setDraft((d) => ({ ...d, intervalMinutes: n }))} />}
      </Field>
      </div>

      {status.issues.length > 0 ? (
        <ul className="field__hint" aria-label="What stops autopilot from running">
          {status.issues.map((i) => <li key={i}>{i}</li>)}
        </ul>
      ) : null}

      <div className="row row--wrap autopilot__actions">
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
        <DataTable<(typeof status.records)[number]> className="autopilot__tasks" columns={taskColumns} rows={status.records} getRowId={(r) => `${r.ref.source}:${workItemLabel(r.ref)}`} />
      )}
    </div>
  )
}

type ObsidianValue = NonNullable<AutopilotConfigView['obsidian']>

/**
 * The filter for a vault folder (ADR-0109): which folder, which header field says "ready" and which names whose tasks. The lists come
 * from reading the vault (nothing is written, and the main app never changes a note); the assignee is required.
 */
function ObsidianIntakeFields({
  disabled,
  hasVault,
  vault,
  error,
  value,
  onChange
}: {
  disabled: boolean
  hasVault: boolean
  vault?: ObsidianVaultInfo
  error?: string
  value?: ObsidianValue
  onChange(patch: Partial<ObsidianValue>): void
}) {
  if (!hasVault) return <p className="field__hint" role="alert">Choose a vault for this project on its Overview first. Autopilot reads the notes of that vault only.</p>
  const statusField = value?.statusField ?? 'status'
  const valuesOf = (name: string): string[] => vault?.fields.find((f) => f.name === name)?.values ?? []
  const withCurrent = (options: readonly string[], current: string | undefined): string[] => (current && !options.includes(current) ? [current, ...options] : [...options])
  const names = withCurrent((vault?.fields ?? []).map((f) => f.name), value?.assigneeField)
  const statusNames = withCurrent((vault?.fields ?? []).map((f) => f.name), statusField)
  const ready = value?.readyValues ?? []
  return (
    <>
      <p className="field__hint">Reads the notes of {vault?.vaultName ? `“${vault.vaultName}”` : 'the vault'} on this computer. Nothing is written back: the note keeps whatever status you give it.</p>
      {error ? <p className="field__hint" role="alert">Could not read the vault: {error}</p> : null}
      {vault?.truncated ? <p className="field__hint">The vault is large: the lists below may be incomplete.</p> : null}
      <div className="form-row">
        <Field label="Folder of the tasks">
          {(id) => (
            <Select id={id} disabled={disabled} value={value?.folder ?? ''} onChange={(e) => onChange({ folder: e.target.value })}>
              <option value="">Choose…</option>
              {withCurrent(vault?.folders ?? [], value?.folder).map((f) => <option key={f} value={f}>{f}</option>)}
            </Select>
          )}
        </Field>
        <Field label="Status field">
          {(id) => (
            <Select id={id} disabled={disabled} value={statusField} onChange={(e) => onChange({ statusField: e.target.value, readyValues: [] })}>
              {statusNames.map((n) => <option key={n} value={n}>{n}</option>)}
            </Select>
          )}
        </Field>
      </div>
      <div className="field" role="group" aria-labelledby="autopilot-obsidian-ready">
        <span id="autopilot-obsidian-ready" className="field__label">Ready when the status is</span>
        <div className="row row--wrap">
          {withCurrent(valuesOf(statusField), undefined).map((v) => {
            const checked = ready.includes(v)
            return (
              <label key={v} className="row">
                <Checkbox checked={checked} disabled={disabled} onChange={() => onChange({ readyValues: checked ? ready.filter((r) => r !== v) : [...ready, v] })} />
                <span>{v}</span>
              </label>
            )
          })}
        </div>
      </div>
      <div className="form-row">
        <Field label="Assignee field" hint="A field of the note’s header that names who it is for.">
          {(id) => (
            <Select id={id} disabled={disabled} value={value?.assigneeField ?? ''} onChange={(e) => onChange({ assigneeField: e.target.value, assigneeValue: '' })}>
              <option value="">Choose…</option>
              {names.map((n) => <option key={n} value={n}>{n}</option>)}
            </Select>
          )}
        </Field>
        <Field label="Your name in that field" hint="Required: only notes with your name are taken. [[ ]] and an alias are ignored.">
          {(id) => (
            <>
              <TextInput id={id} disabled={disabled} list={`${id}-names`} value={value?.assigneeValue ?? ''} onChange={(e) => onChange({ assigneeValue: e.target.value })} />
              <datalist id={`${id}-names`}>{valuesOf(value?.assigneeField ?? '').map((v) => <option key={v} value={v} />)}</datalist>
            </>
          )}
        </Field>
      </div>
    </>
  )
}
