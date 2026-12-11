import { useMemo, useRef, useState } from 'react'
import type { MemoryEntry } from '@shared/domain'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button, IconButton } from '@/components/Button'
import { Card, CardHeader } from '@/components/Card'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, Select, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { SearchInput } from '@/components/SearchInput'
import { Link } from '@/components/Link'
import { MetaRow } from '@/components/MetaRow'
import { Meter } from '@/components/Meter'
import { Modal } from '@/components/Modal'
import { PageHeader } from '@/components/PageHeader'
import { RelativeTime } from '@/components/RelativeTime'
import { SectionHeading } from '@/components/SectionHeading'
import { SkeletonBlock } from '@/components/Skeleton'
import { StatusLabel } from '@/components/StatusLabel'
import { ResultCount, Toolbar } from '@/components/Toolbar'
import { Tooltip } from '@/components/Tooltip'
import { errorMessage } from '@/lib/errors'
import { pluralize } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { useBusy } from '@/lib/useBusy'
import { stepsReadVariable } from '@/lib/steps'
import { LONG_NOTE_CHARS, charsForFactory, groupMemory, isLongNote, type MemoryFactoryRef, type MemoryGroup } from '@/lib/memoryGroups'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import { NoteLength } from './NoteLength'
import './memory.css'

type Draft = Pick<MemoryEntry, 'scope' | 'title' | 'text' | 'pinned'> & { id?: string; source?: MemoryEntry['source'] }

function EntryDialog({ draft, scopes, onClose, onSaved }: {
  draft: Draft | null
  scopes: { id: string; label: string }[]
  onClose(): void
  onSaved(entry: MemoryEntry): void
}) {
  const [form, setForm] = useState<Draft | null>(draft)
  const [prev, setPrev] = useState(draft)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const titleRef = useRef<HTMLInputElement>(null)
  // Re-seed the form whenever a different draft is opened.
  if (draft !== prev) {
    setPrev(draft)
    setForm(draft)
    setError(undefined)
  }

  const save = async (): Promise<void> => {
    if (!form) return
    setBusy(true)
    try {
      const saved = await api.memory.save({ ...form, title: form.title.trim() })
      toast.success(form.id ? 'Memory updated' : 'Memory saved')
      onSaved(saved)
      onClose()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={form !== null}
      onClose={onClose}
      title={form?.id ? 'Edit memory' : 'New memory'}
      description="A short, lasting fact later runs need and your project’s own docs (README, AGENTS.md, decision records) don’t already say. Steps read it through {{memory}}."
      size="lg"
      initialFocus={titleRef}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!form || form.text.trim() === ''} onClick={() => void save()}>Save</Button>
        </>
      }
    >
      {form ? (
        <div className="stack">
          <div className="form-row">
            <Field label="Title">
              {(id) => <input id={id} ref={titleRef} className="input" value={form.title} placeholder="Short label" onChange={(e) => setForm({ ...form, title: e.target.value })} />}
            </Field>
            <Field label="Scope">
              {(id) => (
                <Select id={id} value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })}>
                  {scopes.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </Select>
              )}
            </Field>
          </div>
          <Field label="Content" error={error}>
            {(id) => <textarea id={id} className="input input--mono" rows={10} value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} />}
          </Field>
          <NoteLength text={form.text} />
          <Switch checked={form.pinned} onChange={(pinned) => setForm({ ...form, pinned })} label="Pinned" description="Pinned entries are injected first and survive budget trimming longest." />
        </div>
      ) : null}
    </Modal>
  )
}

const GUIDE_KEEP = ['Preferences that hold everywhere (“answer in Portuguese”, “use pnpm”)', 'Facts about this machine or a repo you don’t want to commit to', 'Things a run learned that no doc says yet']
const GUIDE_REPO = ['How the project is built, tested and laid out', 'Decisions and their reasons', 'What a run did: that is in History']

function MemoryGuide() {
  return (
    <Card tone="sunken" className="memory-guide" role="note" aria-label="What belongs in memory">
      <div className="memory-guide__col">
        <SectionHeading as="h2" size="sub"><span className="memory-guide__title"><Icon name="check" size={13} /> Keep here</span></SectionHeading>
        <ul>{GUIDE_KEEP.map((t) => <li key={t}>{t}</li>)}</ul>
      </div>
      <div className="memory-guide__col memory-guide__col--repo">
        <SectionHeading as="h2" size="sub"><span className="memory-guide__title"><Icon name="file" size={13} /> Belongs in the project’s docs</span></SectionHeading>
        <ul>{GUIDE_REPO.map((t) => <li key={t}>{t}</li>)}</ul>
        <MetaRow tone="muted" items={['Agents already read README, AGENTS.md and decision records from the project folder, and they stay current when the code changes.']} />
      </div>
    </Card>
  )
}

function GroupHead({ group, all, budget }: { group: MemoryGroup; all: readonly MemoryEntry[]; budget: number }) {
  const own = group.entries.reduce((sum, e) => sum + e.text.length, 0)
  if (group.kind === 'global' || group.kind === 'orphan') {
    const global = group.kind === 'global'
    return (
      <header className="memory-group__head">
        <span className="memory-group__icon" aria-hidden><Icon name={global ? 'globe' : 'alert'} size={16} /></span>
        <div className="memory-group__label">
          <SectionHeading as="h2">{global ? 'Global' : 'Factory no longer exists'}</SectionHeading>
          <MetaRow tone="muted" items={[global ? 'Every factory that reads memory gets these, in every project.' : 'Nothing reads these. Delete them, or edit one and make it Global.']} />
        </div>
        <span className="memory-group__size faint">{pluralize(own, 'character')}</span>
      </header>
    )
  }
  const perRun = charsForFactory(all, group.factory.id)
  return (
    <header className="memory-group__head">
      <span className="memory-group__icon" aria-hidden><Icon name="flow" size={16} /></span>
      <div className="memory-group__label">
        <SectionHeading as="h2" className="truncate">{group.factory.name}</SectionHeading>
        <MetaRow tone="muted" items={['Only this factory reads these', group.factory.projectName && <span key="project">project <strong>{group.factory.projectName}</strong></span>]} />
      </div>
      {group.factory.reads ? (
        <Tooltip label="Global notes plus this factory’s own, before the budget cut">
          <span className={`memory-group__size${perRun > budget ? ' memory-group__size--over' : ' faint'}`}>
            {perRun.toLocaleString()} of {budget.toLocaleString()} per run
          </span>
        </Tooltip>
      ) : (
        <Badge tone="warning" icon="alert" title="No step of this factory has {{memory}} in its prompt, so these notes are never sent.">Not read</Badge>
      )}
    </header>
  )
}

/** Mirrors the `memoryBudgetChars` default in the settings schema, which the renderer does not load. */
const DEFAULT_MEMORY_BUDGET_CHARS = 8_000

export function MemoryPage() {
  useDocumentTitle('Memory · Forgeloop')
  const factories = useCatalog((s) => s.factories.data)
  const projects = useCatalog((s) => s.projects.data)
  const settings = useCatalog((s) => s.settings.data)
  const settingsState = useCatalog((s) => s.settings.state)
  const { data, error, loading, reload, setData } = useAsync(() => api.memory.list(), [])
  const [scope, setScope] = useState('all')
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)

  const scopes = useMemo(() => [{ id: 'global', label: 'Global · every factory, every project' }, ...factories.map((f) => ({ id: f.id, label: `${f.name} · only this factory` }))], [factories])

  const entries = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return (data ?? [])
      .filter((e) => scope === 'all' || e.scope === scope)
      .filter((e) => !needle || `${e.title} ${e.text}`.toLowerCase().includes(needle))
  }, [data, scope, query])

  const readers = useMemo(() => factories.filter((f) => stepsReadVariable(f.steps, 'memory')), [factories])
  const refs = useMemo<MemoryFactoryRef[]>(
    () => factories.map((f) => ({ id: f.id, name: f.name, projectName: projects.find((p) => p.id === f.projectId)?.name, reads: readers.includes(f) })),
    [factories, projects, readers]
  )
  const groups = useMemo(() => groupMemory(entries, refs), [entries, refs])
  // Until the settings arrive the budget is unknown: a 0 here would flag every entry as over budget. If they never arrive, use the schema default.
  const budgetPending = !settings && settingsState !== 'error'
  const budget = settings?.memoryBudgetChars ?? DEFAULT_MEMORY_BUDGET_CHARS
  // What one run is offered: global alone, global plus the chosen factory's, or, across everything, the heaviest factory.
  const { injected, heaviest } = useMemo(() => {
    const all = data ?? []
    if (scope === 'global') return { injected: charsForFactory(all.filter((e) => e.scope === 'global'), 'global'), heaviest: undefined }
    if (scope !== 'all') return { injected: charsForFactory(all, scope), heaviest: undefined }
    let best: { injected: number; heaviest?: string } = { injected: charsForFactory(all, 'global'), heaviest: undefined }
    for (const f of refs) {
      const n = charsForFactory(all, f.id)
      if (n > best.injected) best = { injected: n, heaviest: f.name }
    }
    return best
  }, [data, scope, refs])

  const upsert = (entry: MemoryEntry): void =>
    setData((current) => (current ?? []).some((e) => e.id === entry.id) ? (current ?? []).map((e) => (e.id === entry.id ? entry : e)) : [...(current ?? []), entry])

  const entryBusy = useBusy()
  const togglePin = async (entry: MemoryEntry): Promise<void> => {
    try {
      upsert(await api.memory.save({ ...entry, pinned: !entry.pinned }))
    } catch (e) {
      toast.error('Could not update the entry', errorMessage(e))
    }
  }

  const remove = async (entry: MemoryEntry): Promise<void> => {
    const ok = await confirm({
      title: 'Delete this memory?',
      message: `“${entry.title || entry.text.slice(0, 60)}” will no longer be injected into prompts.`,
      confirmLabel: 'Delete memory',
      danger: true
    })
    if (!ok) return
    try {
      await api.memory.delete(entry.id)
      setData((current) => (current ?? []).filter((e) => e.id !== entry.id))
      toast.success('Memory deleted')
    } catch (e) {
      toast.error('Could not delete the entry', errorMessage(e))
    }
  }

  const blank: Draft = { scope: scope === 'all' ? 'global' : scope, title: '', text: '', pinned: false }

  return (
    <div className="page">
      <PageHeader
        title="Memory"
        subtitle="Short notes for what your project’s docs don’t already say. A step only reads them when its prompt has {{memory}}."
        actions={<Button variant="primary" icon="plus" onClick={() => setDraft(blank)}>New entry</Button>}
      />
      <div className="page__inner">
        {error ? (
          <ErrorState title="Could not load memory" message={error} onRetry={reload} />
        ) : (loading && !data) || budgetPending ? (
          <SkeletonBlock rows={6} label="Loading memory" />
        ) : (
          <>
            <div className={`callout callout--${readers.length === 0 ? 'warning' : 'info'}`} role="note">
              <Icon name={readers.length === 0 ? 'alert' : 'info'} size={16} />
              <div className="callout__body">
                {readers.length === 0
                  ? 'None of your factories reads memory yet, so these notes are not used. Add {{memory}} to a step\'s prompt (Steps tab) to use them.'
                  : `Read by ${readers.map((f) => f.name).slice(0, 3).join(', ')}${readers.length > 3 ? ` and ${readers.length - 3} more` : ''}.`}
              </div>
            </div>
            <MemoryGuide />
            <Toolbar end={<ResultCount count={entries.length} total={(data ?? []).length} noun="entry" plural="entries" />}>
              <SearchInput aria-label="Search memory" placeholder="Search memory" value={query} onChange={setQuery} hotkey data-search-input />
              <Select aria-label="Filter by scope" value={scope} onChange={(e) => setScope(e.target.value)}>
                <option value="all">Everything</option>
                {scopes.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </Select>
            </Toolbar>

            <Card className="memory-budget" role="group" aria-label="Memory budget">
              <div className="memory-budget__text">
                <strong>{injected.toLocaleString()}</strong> of {budget.toLocaleString()} characters per run
                <span className="faint">
                  {' · '}
                  {scope === 'all' ? (heaviest ? `the most any factory reads (${heaviest}: global + its own)` : 'global notes') : scope === 'global' ? 'global notes, read by every factory' : 'global + this factory’s own'}
                </span>
              </div>
              <Meter label="Memory used" ratio={budget > 0 ? injected / budget : 0} level={injected > budget ? 'over' : 'neutral'} valueText={`${injected.toLocaleString()} of ${budget.toLocaleString()} characters`} />
              {injected > budget ? <StatusLabel tone="warning" icon="alert">Over budget: the oldest unpinned entries are left out of prompts. Change the budget in Settings.</StatusLabel> : null}
            </Card>

            {entries.length === 0 ? (
              <EmptyState
                icon="database"
                title={(data ?? []).length === 0 ? 'No memory yet' : 'No matching entries'}
                description={(data ?? []).length === 0 ? 'Add a short fact that later runs need and your project’s docs don’t say, or keep one from a run’s output.' : 'Try another search or scope.'}
              >
                {(data ?? []).length === 0 ? (
                  <Button variant="primary" icon="plus" onClick={() => setDraft(blank)}>New entry</Button>
                ) : (
                  <Button onClick={() => { setQuery(''); setScope('all') }}>{query.trim() ? 'Clear search' : 'Show everything'}</Button>
                )}
              </EmptyState>
            ) : (
              <div className="memory-groups">
                {groups.map((group) => (
                  <section key={group.id} className={`memory-group memory-group--${group.kind}`} aria-label={group.kind === 'factory' ? `${group.factory.name} memory` : group.kind === 'global' ? 'Global memory' : 'Memory of a deleted factory'}>
                    <GroupHead group={group} all={data ?? []} budget={budget} />
                    <ul className="memory-list">
                      {group.entries.map((entry) => (
                        <Card as="li" key={entry.id} className="memory-entry" aria-busy={entryBusy.busy === entry.id || undefined}>
                          <CardHeader
                            as="h3"
                            title={
                              <button type="button" className="memory-entry__open" data-nav-item onClick={() => setDraft({ ...entry })}>
                                {entry.pinned ? <Icon name="pin" size={13} aria-label="Pinned" /> : null}
                                <span className="truncate">{entry.title || 'Untitled'}</span>
                              </button>
                            }
                            actions={
                              <>
                                {isLongNote(entry) ? <Badge tone="warning" icon="alert">Long note</Badge> : null}
                                <IconButton icon="pin" size="sm" label={entry.pinned ? 'Unpin' : 'Pin'} active={entry.pinned} disabled={entryBusy.busy === entry.id} onClick={() => void entryBusy.run(entry.id, () => togglePin(entry))} />
                                <IconButton icon="edit" size="sm" label="Edit" onClick={() => setDraft({ ...entry })} />
                                <IconButton icon="trash" variant="danger" size="sm" label="Delete" disabled={entryBusy.busy === entry.id} onClick={() => void entryBusy.run(entry.id, () => remove(entry))} />
                              </>
                            }
                          />
                          <p className="memory-entry__text">{entry.text}</p>
                          {isLongNote(entry) ? (
                            <StatusLabel tone="warning" icon="alert">
                              Over {LONG_NOTE_CHARS} characters, this reads like a run report and takes {budget > 0 ? `${Math.round((entry.text.length / budget) * 100)}% of the budget` : 'up the budget'} every run. Edit it down to the facts, or move it to the project’s docs.
                            </StatusLabel>
                          ) : null}
                          <MetaRow
                            items={[
                              pluralize(entry.text.length, 'character'),
                              <RelativeTime key="at" at={entry.createdAt} />,
                              entry.source && <span key="run">from <Link to={{ page: 'history', runId: entry.source.runId }}>run</Link></span>
                            ]}
                          />
                        </Card>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          </>
        )}
      </div>
      <EntryDialog draft={draft} scopes={scopes} onClose={() => setDraft(null)} onSaved={upsert} />
    </div>
  )
}
