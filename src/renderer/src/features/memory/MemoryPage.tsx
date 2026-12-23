import { useMemo, useState } from 'react'
import { SearchField } from 'aifactory-ui'
import type { MemoryEntry, Project } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, Select, Switch, TextArea, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Kbd } from '@/components/Kbd'
import { Link } from '@/components/Link'
import { PageHeader } from '@/components/PageHeader'
import { Row, Rows, RowsHeading } from '@/components/Rows'
import { SkeletonBlock } from '@/components/Skeleton'
import { SplitView } from '@/components/SplitView'
import { useLeaveGuard } from '@/lib/useLeaveGuard'
import { errorMessage } from '@/lib/errors'
import { formatRelative } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { filterByWords } from '@/lib/listFilter'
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
      className="memory-editor"
      aria-label={entry ? 'Edit note' : 'New note'}
      onSubmit={(e) => {
        e.preventDefault()
        onSave()
      }}
    >
      <header className="pane__head"><h2 className="pane__title">{entry ? 'Edit note' : 'New note'}</h2></header>
      <div className="pane__scroll">
        <div className="pane__body memory-fields prose-width">
          <Field label="Title (optional)">{(id) => <TextInput id={id} value={draft.title} onChange={(e) => onChange({ title: e.target.value })} />}</Field>
          <Field label="Note" error={error}>{(id) => <TextArea id={id} rows={12} autoFocus value={draft.text} onChange={(e) => onChange({ text: e.target.value })} />}</Field>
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
        </div>
      </div>
      <footer className="pane__foot">
        {isDirty(editing) ? <span className="muted" role="status">Not saved yet</span> : null}
        <span className="spacer" />
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" loading={busy} disabled={!draft.text.trim() || (!!entry && !isDirty(editing))}>Save</Button>
      </footer>
    </form>
  )
}

/** A note as it is read: its text, who gets it, and what can be done with it. */
function NoteView({ entry, readBy, onEdit, onDelete }: { entry: MemoryEntry; readBy: string; onEdit(): void; onDelete(): void }) {
  return (
    <>
      <header className="pane__head"><h2 className="pane__title memory-title">{entry.title || 'Note'}</h2></header>
      <div className="pane__scroll">
        <div className="pane__body">
          <dl className="facts">
            <dt>Read by</dt>
            <dd>{readBy}</dd>
            {entry.pinned ? <><dt>Pinned</dt><dd>Kept when there are more notes than one run can read</dd></> : null}
            <dt>Saved</dt>
            <dd>{formatRelative(entry.createdAt)}{entry.source ? <> · <Link to={{ page: 'history', runId: entry.source.runId, step: entry.source.path }}>From a run</Link></> : null}</dd>
          </dl>
          <section className="pane-section" aria-label="Text">
            <p className="memory-text prose-width">{entry.text}</p>
          </section>
        </div>
      </div>
      <footer className="pane__foot">
        <Button variant="ghost" icon="trash" aria-label={`Delete ${entry.title || 'note'}`} onClick={onDelete}>Delete</Button>
        <span className="spacer" />
        <Button icon="edit" aria-label={`Edit ${entry.title || 'note'}`} onClick={onEdit}>Edit</Button>
      </footer>
    </>
  )
}

/** Notes of a project come before those of single factories; what nobody reads any more is last. */
const groupRank = (group: MemoryGroup, project: Project | undefined): number => (group.kind === 'global' ? 0 : project ? 1 : group.kind === 'factory' ? 2 : 3)

function groupTitle(group: MemoryGroup, project: Project | undefined): string {
  if (group.kind === 'global') return 'Every factory'
  if (group.kind === 'factory') return group.factory.name
  return project ? `Every factory of ${project.name}` : 'Notes nobody reads'
}

function groupNote(group: MemoryGroup, project: Project | undefined): string | undefined {
  if (group.kind === 'global' || project) return undefined
  if (group.kind === 'orphan') return 'Their factory or project was deleted. Edit one to give it to another, or delete it.'
  return group.factory.reads ? undefined : 'No step of this factory uses {{memory}}, so these notes are not read.'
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
  const [query, setQuery] = useState('')
  // Undefined until a note is chosen: then the first one. Null after going back to the list.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined)
  const entries = data ?? []
  const shown = filterByWords(entries, query, (e) => `${e.title} ${e.text}`)
  const projectOf = (group: MemoryGroup): Project | undefined => projects.find((p) => projectScope(p.id) === group.id)
  const byRank = (list: MemoryGroup[]): MemoryGroup[] => list.sort((a, b) => groupRank(a, projectOf(a)) - groupRank(b, projectOf(b)))
  const groups = byRank(groupMemory(shown, refs))
  const selected = chosen === null ? undefined : (entries.find((e) => e.id === chosen) ?? groups[0]?.entries[0])
  const readBy = (scope: string): string => {
    if (scope === 'global') return 'Every factory, every project'
    const project = projects.find((p) => projectScope(p.id) === scope)
    const factory = refs.find((f) => f.id === scope)
    return project ? `Every factory of ${project.name}` : factory ? `Only ${factory.name}` : 'Nobody (its factory or project was deleted)'
  }
  const readers = refs.filter((f) => f.reads)
  const limit = settings?.memoryBudgetChars ?? DEFAULT_MEMORY_BUDGET_CHARS
  // What the factory with the most to read is offered.
  const charsOf = (scope: string): number => entries.filter((e) => e.scope === scope).reduce((sum, e) => sum + e.text.length, 0)
  const most = Math.max(charsForFactory(entries, 'global'), ...factories.map((f) => charsForFactory(entries, f.id) + (f.projectId ? charsOf(projectScope(f.projectId)) : 0)))

  /** Asks first when the note being written has changes. False keeps everything as it is. */
  const letGo = async (): Promise<boolean> => !dirty || confirm({ ...DISCARD, danger: true })
  const open = async (next: Omit<Editing, 'draft'>): Promise<void> => {
    if (!(await letGo())) return
    setSaveError(undefined)
    setEditing({ ...next, draft: next.start })
  }
  const choose = async (id: string | null): Promise<void> => {
    if (!(await letGo())) return
    setEditing(undefined)
    setChosen(id)
  }
  const edit = (entry: MemoryEntry): Promise<void> => open({ entry, start: { scope: entry.scope, title: entry.title, text: entry.text, pinned: entry.pinned } })
  const cancel = async (): Promise<void> => {
    if (await letGo()) setEditing(undefined)
  }
  const put = (saved: MemoryEntry): void => setData((current) => [...(current ?? []).filter((e) => e.id !== saved.id), saved])
  const save = async (): Promise<void> => {
    if (!editing || busy || !editing.draft.text.trim()) return
    setBusy(true)
    setSaveError(undefined)
    try {
      const saved = await api.memory.save({ ...editing.entry, ...editing.draft, title: editing.draft.title.trim() })
      put(saved)
      setChosen(saved.id)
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
  const adding = editing !== undefined && !editing.entry
  const detail = editing ? (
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
  ) : selected ? (
    <NoteView key={selected.id} entry={selected} readBy={readBy(selected.scope)} onEdit={() => void edit(selected)} onDelete={() => void remove(selected)} />
  ) : null

  const empty = data !== undefined && entries.length === 0

  return (
    <div className="page">
      <PageHeader
        title="Memory"
        {...(entries.length > 0 ? { count: entries.length } : {})}
        actions={
          empty ? undefined : (
            <>
              <SearchField wrapperClassName="memory-search" aria-label="Search notes" placeholder="Search notes" value={query} onValueChange={setQuery} hint={<Kbd shortcut="/" />} data-search-input />
              {adding ? null : <Button variant={editing ? 'secondary' : 'primary'} icon="plus" onClick={add}>New note</Button>}
            </>
          )
        }
      />
      {error && !data ? (
        <ErrorState title="Could not load your notes" message={error} onRetry={reload} />
      ) : loading && !data ? (
        <div className="page__body"><SkeletonBlock rows={6} label="Loading notes" /></div>
      ) : empty && !adding ? (
        <EmptyState icon="bookmark" title="No notes yet" description="Write one here, or save a step’s answer as a note from a run.">
          <Button variant="primary" icon="plus" onClick={add}>New note</Button>
        </EmptyState>
      ) : (
        <SplitView
          name="memory"
          detailLabel="Selected note"
          // A note nobody chose is shown under the list where only one pane fits, not instead of it.
          {...(editing || (chosen && selected?.id === chosen) ? { onBack: () => void choose(null) } : {})}
          detail={detail}
        >
          <div className="pane__scroll">
            {entries.length > 0 && readers.length === 0 ? (
              <div className="memory-notice">
                <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />} title="No factory reads these notes yet">
                  Add {'{{memory}}'} to a step’s instructions, on the factory’s Steps tab.
                </Callout>
              </div>
            ) : null}
            {settings && most > limit ? (
              <div className="memory-notice">
                <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />} title="More notes than one run can read">
                  Up to {most.toLocaleString()} characters for a limit of {limit.toLocaleString()}. The oldest notes that are not pinned are left out. <Link to={{ page: 'settings' }}>Change the limit in Settings</Link>
                </Callout>
              </div>
            ) : null}
            {groups.length === 0 ? (
              query.trim() ? (
                <EmptyState compact icon="search" title="No matching notes" description={`Nothing matches “${query.trim()}”.`}>
                  <Button onClick={() => setQuery('')}>Clear search</Button>
                </EmptyState>
              ) : (
                <EmptyState compact icon="bookmark" title="No notes yet" />
              )
            ) : null}
            {groups.map((group) => {
              const title = groupTitle(group, projectOf(group))
              const note = groupNote(group, projectOf(group))
              return (
                <section key={group.id} aria-label={title}>
                  <RowsHeading count={group.entries.length} end={group.kind === 'factory' && group.factory.projectName ? <span className="memory-where">{group.factory.projectName}</span> : undefined}>{title}</RowsHeading>
                  {note ? <p className="memory-where memory-where--note">{note}</p> : null}
                  <Rows label={title}>
                    {group.entries.map((entry) => (
                      <Row
                        key={entry.id}
                        selected={!adding && entry.id === (editing?.entry ?? selected)?.id}
                        onSelect={() => { if (entry.id !== editing?.entry?.id) void choose(entry.id) }}
                        icon={<Icon name={entry.pinned ? 'pin' : 'bookmark'} size={16} />}
                        title={entry.title || entry.text}
                        sub={entry.title ? entry.text : undefined}
                        end={<>{entry.pinned ? <span>Pinned</span> : null}<span>{formatRelative(entry.createdAt)}</span></>}
                      />
                    ))}
                  </Rows>
                </section>
              )
            })}
          </div>
        </SplitView>
      )}
    </div>
  )
}
