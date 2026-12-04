import { useMemo, useRef, useState } from 'react'
import type { MemoryEntry } from '@shared/domain'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button, IconButton } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, Select, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Kbd } from '@/components/Kbd'
import { Link } from '@/components/Link'
import { Modal } from '@/components/Modal'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { formatDateTime, pluralize } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { stepsReadVariable } from '@/lib/steps'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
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
      description="Entries are injected into prompts through {{memory}}, newest and pinned first, within your budget."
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
          <Switch checked={form.pinned} onChange={(pinned) => setForm({ ...form, pinned })} label="Pinned" description="Pinned entries are injected first and survive budget trimming longest." />
        </div>
      ) : null}
    </Modal>
  )
}

export function MemoryPage() {
  useDocumentTitle('Memory · Forgeloop')
  const factories = useCatalog((s) => s.factories.data)
  const settings = useCatalog((s) => s.settings.data)
  const { data, error, loading, reload, setData } = useAsync(() => api.memory.list(), [])
  const [scope, setScope] = useState('all')
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)

  const scopes = useMemo(() => [{ id: 'global', label: 'Global' }, ...factories.map((f) => ({ id: f.id, label: f.name }))], [factories])
  const scopeLabel = (id: string): string => scopes.find((s) => s.id === id)?.label ?? `Unknown factory (${id})`

  const entries = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return (data ?? [])
      .filter((e) => scope === 'all' || e.scope === scope)
      .filter((e) => !needle || `${e.title} ${e.text}`.toLowerCase().includes(needle))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt - a.createdAt)
  }, [data, scope, query])

  const readers = useMemo(() => factories.filter((f) => stepsReadVariable(f.steps, 'memory')), [factories])
  const budget = settings?.memoryBudgetChars ?? 0
  const injected = useMemo(() => {
    const relevant = (data ?? []).filter((e) => scope === 'all' || e.scope === scope || (scope !== 'global' && e.scope === 'global'))
    return relevant.reduce((sum, e) => sum + e.text.length, 0)
  }, [data, scope])
  const ratio = budget > 0 ? Math.min(1, injected / budget) : 0

  const upsert = (entry: MemoryEntry): void =>
    setData((current) => (current ?? []).some((e) => e.id === entry.id) ? (current ?? []).map((e) => (e.id === entry.id ? entry : e)) : [...(current ?? []), entry])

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
        subtitle="Notes your factories can read in every run. A step only reads them if its prompt asks for memory."
        actions={<Button variant="primary" icon="plus" onClick={() => setDraft(blank)}>New entry</Button>}
      />
      <div className="page__inner">
        {error ? (
          <ErrorState title="Could not load memory" message={error} onRetry={reload} />
        ) : loading && !data ? (
          <SkeletonBlock rows={6} label="Loading memory" />
        ) : (
          <>
            <p className={`memory__readers${readers.length === 0 ? ' memory__readers--none' : ''}`} role="note">
              <Icon name={readers.length === 0 ? 'alert' : 'info'} size={14} />{' '}
              {readers.length === 0
                ? 'None of your factories reads memory yet, so these notes are not used. Add {{memory}} to a step\'s prompt (Design tab) to use them.'
                : `Read by ${readers.map((f) => f.name).slice(0, 3).join(', ')}${readers.length > 3 ? ` and ${readers.length - 3} more` : ''}.`}
            </p>
            <div className="toolbar">
              <div className="search">
                <Icon name="search" />
                <input
                  className="input"
                  type="search"
                  data-search-input
                  aria-label="Search memory"
                  placeholder="Search memory"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && query) {
                      e.stopPropagation()
                      setQuery('')
                    }
                  }}
                />
                {query ? null : <span className="search__hint"><Kbd shortcut="/" /></span>}
              </div>
              <Select aria-label="Filter by scope" value={scope} onChange={(e) => setScope(e.target.value)}>
                <option value="all">All scopes</option>
                {scopes.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </Select>
            </div>

            <div className="memory-budget" role="group" aria-label="Memory budget">
              <div className="memory-budget__text">
                <strong>{injected.toLocaleString()}</strong> of {budget.toLocaleString()} characters
                <span className="faint"> · {scope === 'all' ? 'all entries' : scope === 'global' ? 'global entries' : 'global + this factory'}</span>
              </div>
              <div className={`meter${injected > budget ? ' meter--full' : ''}`} role="meter" aria-label="Memory used" aria-valuemin={0} aria-valuemax={budget} aria-valuenow={injected}>
                <span style={{ width: `${ratio * 100}%` }} />
              </div>
              {injected > budget ? <p className="memory-budget__warn"><Icon name="alert" size={13} /> Over budget: the oldest unpinned entries are left out of prompts. Change the budget in Settings.</p> : null}
            </div>

            {entries.length === 0 ? (
              <EmptyState
                icon="database"
                title={(data ?? []).length === 0 ? 'No memory yet' : 'No matching entries'}
                description={(data ?? []).length === 0 ? 'Save a step output from a run, or add a note by hand, and factories will remember it.' : 'Try another search or scope.'}
              >
                <Button variant="primary" icon="plus" onClick={() => setDraft(blank)}>New entry</Button>
              </EmptyState>
            ) : (
              <ul className="memory-list" aria-label="Memory entries">
                {entries.map((entry) => (
                  <li key={entry.id} className="card memory-entry">
                    <div className="memory-entry__head">
                      <h3 className="memory-entry__title truncate">
                        <button type="button" className="memory-entry__open" data-nav-item onClick={() => setDraft({ ...entry })}>
                          {entry.pinned ? <Icon name="pin" size={13} aria-label="Pinned" /> : null}
                          {entry.title || 'Untitled'}
                        </button>
                      </h3>
                      <Badge tone={entry.scope === 'global' ? 'accent' : 'neutral'}>{scopeLabel(entry.scope)}</Badge>
                      <span className="spacer" />
                      <IconButton icon="pin" size="sm" label={entry.pinned ? 'Unpin' : 'Pin'} active={entry.pinned} onClick={() => void togglePin(entry)} />
                      <IconButton icon="edit" size="sm" label="Edit" onClick={() => setDraft({ ...entry })} />
                      <IconButton icon="trash" size="sm" label="Delete" onClick={() => void remove(entry)} />
                    </div>
                    <p className="memory-entry__text">{entry.text}</p>
                    <div className="memory-entry__meta faint">
                      {pluralize(entry.text.length, 'char')} · {formatDateTime(entry.createdAt)}
                      {entry.source ? (
                        <>
                          {' · from '}
                          <Link to={{ page: 'history', runId: entry.source.runId }}>run</Link>
                        </>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
      <EntryDialog draft={draft} scopes={scopes} onClose={() => setDraft(null)} onSaved={upsert} />
    </div>
  )
}
