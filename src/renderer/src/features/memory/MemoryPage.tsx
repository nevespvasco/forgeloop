import { useMemo, useState } from 'react'
import type { MemoryEntry, Project } from '@shared/domain'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, Select, Switch, TextArea, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Link } from '@/components/Link'
import { PageHeader } from '@/components/PageHeader'
import { SettingsBlock } from '@/components/SettingsList'
import { SkeletonBlock } from '@/components/Skeleton'
import { useLeaveGuard } from '@/lib/useLeaveGuard'
import { errorMessage } from '@/lib/errors'
import { formatRelative } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { charsForFactory, groupMemory, type MemoryFactoryRef, type MemoryGroup } from '@/lib/memoryGroups'
import { stepsReadVariable } from '@/lib/steps'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { toast, useToasts } from '@/state/toasts'
import { NoteLength } from './NoteLength'
import './memory.css'

/** Mirrors the `memoryBudgetChars` default in the settings schema, which the renderer does not load. */
const DEFAULT_MEMORY_BUDGET_CHARS = 8_000

/** A note for a whole project: every factory of it reads the note, new ones included. The core builds and reads the same scope. */
const projectScope = (projectId: string): string => `project:${projectId}`

type Draft = Pick<MemoryEntry, 'scope' | 'title' | 'text' | 'pinned'>
/** The one note being written: `entry` is absent for a new one. */
interface Editing {
  entry?: MemoryEntry
  start: Draft
  draft: Draft
}

const isDirty = ({ start, draft }: Editing): boolean =>
  start.scope !== draft.scope || start.title !== draft.title || start.text !== draft.text || start.pinned !== draft.pinned
const DISCARD = { title: 'Discard your changes?', message: 'This note has changes you have not saved.', confirmLabel: 'Discard' }

function NoteEditor({ editing, factories, projects, busy, error, onChange, onSave, onCancel }: {
  editing: Editing
  factories: readonly MemoryFactoryRef[]
  projects: readonly Project[]
  busy: boolean
  error: string | undefined
  onChange(patch: Partial<Draft>): void
  onSave(): void
  onCancel(): void
}) {
  const { draft, entry } = editing
  const known = draft.scope === 'global' || factories.some((f) => f.id === draft.scope) || projects.some((p) => projectScope(p.id) === draft.scope)
  return (
    <form
      className="note-editor"
      aria-label={entry ? 'Edit note' : 'New note'}
      onSubmit={(e) => {
        e.preventDefault()
        onSave()
      }}
    >
      <Field label="Title (optional)">{(id) => <TextInput id={id} value={draft.title} onChange={(e) => onChange({ title: e.target.value })} />}</Field>
      <Field label="Note" error={error}>{(id) => <TextArea id={id} rows={5} autoFocus value={draft.text} onChange={(e) => onChange({ text: e.target.value })} />}</Field>
      <NoteLength text={draft.text} />
      <Field label="Who reads it">
        {(id) => (
          <Select id={id} value={draft.scope} onChange={(e) => onChange({ scope: e.target.value })}>
            <option value="global">Every factory, every project</option>
            {projects.map((p) => <option key={p.id} value={projectScope(p.id)}>Every factory of {p.name}</option>)}
            {factories.map((f) => <option key={f.id} value={f.id}>Only {f.name}</option>)}
            {known ? null : <option value={draft.scope}>Nobody (its factory or project was deleted)</option>}
          </Select>
        )}
      </Field>
      <Switch label="Pinned" description="Kept when there are more notes than one run can read." checked={draft.pinned} onChange={(pinned) => onChange({ pinned })} />
      <div className="note-editor__actions">
        {isDirty(editing) ? <span className="muted" role="status">Not saved yet</span> : null}
        <span className="spacer" />
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" loading={busy} disabled={!draft.text.trim() || (!!entry && !isDirty(editing))}>Save</Button>
      </div>
    </form>
  )
}

function groupTitle(group: MemoryGroup, project: Project | undefined): string {
  if (group.kind === 'global') return 'Every factory'
  if (group.kind === 'factory') return group.factory.name
  return project ? `Every factory of ${project.name}` : 'Notes nobody reads'
}

function groupNote(group: MemoryGroup, project: Project | undefined): string | undefined {
  if (group.kind === 'global' || project) return undefined
  if (group.kind === 'orphan') return 'Their factory or project was deleted. Edit one to give it to another, or delete it.'
  return group.factory.reads ? group.factory.projectName : 'No step of this factory uses {{memory}}, so these notes are not read.'
}

/** Notes kept between runs, by who reads them. One note is written at a time, and an unsaved one is never dropped without asking. */
export function MemoryPage() {
  useDocumentTitle('Memory · Forgeloop')
  const factories = useCatalog((s) => s.factories.data)
  const projects = useCatalog((s) => s.projects.data)
  const settings = useCatalog((s) => s.settings.data)
  const { data, error, loading, reload, setData } = useAsync(() => api.memory.list(), [])
  const [editing, setEditing] = useState<Editing>()
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState<string>()
  const dirty = editing !== undefined && isDirty(editing)
  useLeaveGuard('memory', dirty, DISCARD)

  const refs = useMemo<MemoryFactoryRef[]>(
    () =>
      factories.map((f) => {
        const projectName = projects.find((p) => p.id === f.projectId)?.name
        return { id: f.id, name: f.name, reads: stepsReadVariable(f.steps, 'memory'), ...(projectName ? { projectName } : {}) }
      }),
    [factories, projects]
  )
  const entries = data ?? []
  const groups = groupMemory(entries, refs)
  const readers = refs.filter((f) => f.reads)
  const limit = settings?.memoryBudgetChars ?? DEFAULT_MEMORY_BUDGET_CHARS
  // What the factory with the most to read is offered.
  const charsOf = (scope: string): number => entries.filter((e) => e.scope === scope).reduce((sum, e) => sum + e.text.length, 0)
  const most = Math.max(charsForFactory(entries, 'global'), ...factories.map((f) => charsForFactory(entries, f.id) + (f.projectId ? charsOf(projectScope(f.projectId)) : 0)))

  const open = async (next: Omit<Editing, 'draft'>): Promise<void> => {
    if (dirty && !(await confirm({ ...DISCARD, danger: true }))) return
    setSaveError(undefined)
    setEditing({ ...next, draft: next.start })
  }
  const edit = (entry: MemoryEntry): Promise<void> => open({ entry, start: { scope: entry.scope, title: entry.title, text: entry.text, pinned: entry.pinned } })
  const cancel = async (): Promise<void> => {
    if (dirty && !(await confirm({ ...DISCARD, danger: true }))) return
    setEditing(undefined)
  }
  const put = (saved: MemoryEntry): void => setData((current) => [...(current ?? []).filter((e) => e.id !== saved.id), saved])
  const save = async (): Promise<void> => {
    if (!editing || busy || !editing.draft.text.trim()) return
    setBusy(true)
    setSaveError(undefined)
    try {
      put(await api.memory.save({ ...editing.entry, ...editing.draft, title: editing.draft.title.trim() }))
      setEditing(undefined)
      toast.success('Note saved')
    } catch (e) {
      setSaveError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const remove = async (entry: MemoryEntry): Promise<void> => {
    try {
      await api.memory.delete(entry.id)
      setData((current) => (current ?? []).filter((e) => e.id !== entry.id))
      const undo = (): void => void api.memory.save(entry).then(put).catch((e: unknown) => toast.error('Could not bring the note back', errorMessage(e)))
      useToasts.getState().push({ kind: 'info', title: 'Note deleted', message: entry.title || undefined, action: { label: 'Undo', run: undo }, durationMs: 10_000 })
    } catch (e) {
      toast.error('Could not delete the note', errorMessage(e))
    }
  }

  const add = (): void => void open({ start: { scope: 'global', title: '', text: '', pinned: false } })
  const editor = editing ? (
    <NoteEditor
      key={editing.entry?.id ?? 'new'}
      editing={editing}
      factories={refs}
      projects={projects}
      busy={busy}
      error={saveError}
      onChange={(patch) => setEditing((current) => (current ? { ...current, draft: { ...current.draft, ...patch } } : current))}
      onSave={() => void save()}
      onCancel={() => void cancel()}
    />
  ) : null
  const adding = editing !== undefined && !editing.entry

  return (
    <div className="page">
      <PageHeader
        title="Memory"
        subtitle="Short notes your runs can read: preferences, facts about this machine, things a run learned. What the project’s own docs say does not need a note."
        actions={adding || (data && entries.length === 0) ? undefined : <Button variant="primary" icon="plus" onClick={add}>New note</Button>}
      />
      <div className="page__inner memory">
        {error && !data ? (
          <ErrorState title="Could not load your notes" message={error} onRetry={reload} />
        ) : loading && !data ? (
          <SkeletonBlock rows={6} label="Loading notes" />
        ) : (
          <>
            {adding ? <SettingsBlock title="New note">{editor}</SettingsBlock> : null}
            {entries.length > 0 && readers.length === 0 ? (
              <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />} title="No factory reads these notes yet">
                Add {'{{memory}}'} to a step’s instructions, on the factory’s Steps tab.
              </Callout>
            ) : null}
            {settings && most > limit ? (
              <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />} title="More notes than one run can read">
                Up to {most.toLocaleString()} characters for a limit of {limit.toLocaleString()}. The oldest notes that are not pinned are left out. <Link to={{ page: 'settings' }}>Change the limit in Settings</Link>
              </Callout>
            ) : null}
            {entries.length === 0 && !adding ? (
              <EmptyState icon="bookmark" title="No notes yet" description="Write one here, or save a step’s answer as a note from a run.">
                <Button variant="primary" icon="plus" onClick={add}>New note</Button>
              </EmptyState>
            ) : null}
            {groups.map((group) => {
              const project = projects.find((p) => projectScope(p.id) === group.id)
              return (
              <SettingsBlock key={group.id} title={groupTitle(group, project)} description={groupNote(group, project)}>
                <ul className="notes">
                  {group.entries.map((entry) => (
                    <li key={entry.id} className="note">
                      {editing?.entry?.id === entry.id ? (
                        editor
                      ) : (
                        <>
                          <div className="note__body">
                            {entry.title ? <p className="note__title">{entry.title}</p> : null}
                            <p className="note__text">{entry.text}</p>
                            <p className="note__facts muted">
                              {entry.pinned ? <Badge>Pinned</Badge> : null}
                              <span>{formatRelative(entry.createdAt)}</span>
                              {entry.source ? <Link to={{ page: 'history', runId: entry.source.runId, step: entry.source.path }}>From a run</Link> : null}
                            </p>
                          </div>
                          <div className="note__actions">
                            <Button size="sm" variant="ghost" aria-label={`Edit ${entry.title || 'note'}`} onClick={() => void edit(entry)}>Edit</Button>
                            <Button size="sm" variant="ghost" aria-label={`Delete ${entry.title || 'note'}`} onClick={() => void remove(entry)}>Delete</Button>
                          </div>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              </SettingsBlock>
              )
            })}
          </>
        )}
      </div>
    </div>
  )
}
