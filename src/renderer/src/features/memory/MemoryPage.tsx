import { useMemo, useRef, useState } from 'react'
import { MemoryPanel } from '@nevespvasco/dark-ui-kit'
import type { MemoryEntry } from '@shared/domain'
import { api } from '@/api'
import { ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { stepsReadVariable } from '@/lib/steps'
import { charsForFactory } from '@/lib/memoryGroups'
import { memoryCategories, toKitMemory } from '@/kit/memory'
import { useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'
import './memory.css'

const GUIDE_KEEP = ['Preferences that hold everywhere (“answer in Portuguese”, “use pnpm”)', 'Facts about this machine or a repo you don’t want to commit to', 'Things a run learned that no doc says yet']
const GUIDE_REPO = ['How the project is built, tested and laid out', 'Decisions and their reasons', 'What a run did: that is in History']

function MemoryGuide() {
  return (
    <div className="memory-guide" role="note" aria-label="What belongs in memory">
      <div className="memory-guide__col">
        <h2 className="memory-guide__title"><Icon name="check" size={13} /> Keep here</h2>
        <ul>{GUIDE_KEEP.map((t) => <li key={t}>{t}</li>)}</ul>
      </div>
      <div className="memory-guide__col memory-guide__col--repo">
        <h2 className="memory-guide__title"><Icon name="file" size={13} /> Belongs in the project’s docs</h2>
        <ul>{GUIDE_REPO.map((t) => <li key={t}>{t}</li>)}</ul>
        <p className="faint">Agents already read README, AGENTS.md and decision records from the project folder, and they stay current when the code changes.</p>
      </div>
    </div>
  )
}

/** Mirrors the `memoryBudgetChars` default in the settings schema, which the renderer does not load. */
const DEFAULT_MEMORY_BUDGET_CHARS = 8_000

/** What is remembered between runs: the kit's memory list, by scope, with what one run is offered against the budget. */
export function MemoryPage() {
  useDocumentTitle('Memory · Forgeloop')
  const factories = useCatalog((s) => s.factories.data)
  const settings = useCatalog((s) => s.settings.data)
  const settingsState = useCatalog((s) => s.settings.state)
  const { data, error, loading, reload, setData } = useAsync(() => api.memory.list(), [])
  const [category, setCategory] = useState<string | null>(null)

  const categories = useMemo(() => memoryCategories(data ?? [], factories), [data, factories])
  const memories = useMemo(() => (data ?? []).map((e) => toKitMemory(e)), [data])
  const readers = useMemo(() => factories.filter((f) => stepsReadVariable(f.steps, 'memory')), [factories])
  // Until the settings arrive the budget is unknown: a 0 here would flag every entry as over budget. If they never arrive, use the schema default.
  const budgetPending = !settings && settingsState !== 'error'
  const budget = settings?.memoryBudgetChars ?? DEFAULT_MEMORY_BUDGET_CHARS
  // What one run is offered: global alone, global plus the chosen factory's, or, across everything, the heaviest factory.
  const injected = useMemo(() => {
    const all = data ?? []
    if (category === 'global') return charsForFactory(all.filter((e) => e.scope === 'global'), 'global')
    if (category !== null) return charsForFactory(all, category)
    return Math.max(charsForFactory(all, 'global'), ...factories.map((f) => charsForFactory(all, f.id)))
  }, [data, category, factories])

  const create = (text: string, scope: string): void => {
    void api.memory
      .save({ scope, title: '', text, pinned: false })
      .then((saved: MemoryEntry) => setData((current) => [...(current ?? []), saved]))
      .catch((e: unknown) => toast.error('Could not save the entry', errorMessage(e)))
  }
  const forgotten = useRef(new Map<string, MemoryEntry>())
  const forget = (id: string): void => {
    const entry = (data ?? []).find((e) => e.id === id)
    if (!entry) return
    forgotten.current.set(id, entry)
    setData((current) => (current ?? []).filter((e) => e.id !== id))
    void api.memory.delete(id).catch((e: unknown) => {
      setData((current) => [...(current ?? []), entry])
      toast.error('Could not delete the entry', errorMessage(e))
    })
  }
  // The kit's list lets you take a forgotten note back: it is written again, as it was.
  const undo = (id: string): void => {
    const entry = forgotten.current.get(id)
    if (!entry) return
    forgotten.current.delete(id)
    void api.memory
      .save(entry)
      .then((saved: MemoryEntry) => setData((current) => [...(current ?? []), saved]))
      .catch((e: unknown) => toast.error('Could not bring the entry back', errorMessage(e)))
  }

  return (
    <div className="page">
      <PageHeader title="Memory" subtitle="Short notes for what your project’s docs don’t already say. A step only reads them when its prompt has {{memory}}." />
      <div className="page__inner">
        {error ? (
          <ErrorState title="Could not load memory" message={error} onRetry={reload} />
        ) : (loading && !data) || budgetPending ? (
          <SkeletonBlock rows={6} label="Loading memory" />
        ) : (
          <>
            <p className={`memory__readers${readers.length === 0 ? ' memory__readers--none' : ''}`} role="note">
              <Icon name={readers.length === 0 ? 'alert' : 'info'} size={14} />{' '}
              {readers.length === 0
                ? 'None of your factories reads memory yet, so these notes are not used. Add {{memory}} to a step\'s prompt (Steps tab) to use them.'
                : `Read by ${readers.map((f) => f.name).slice(0, 3).join(', ')}${readers.length > 3 ? ` and ${readers.length - 3} more` : ''}.`}
            </p>
            <MemoryGuide />
            <div className="memory-budget" role="group" aria-label="Memory budget">
              <div className="memory-budget__text">
                <strong>{injected.toLocaleString()}</strong> of {budget.toLocaleString()} characters per run
              </div>
              {injected > budget ? <p className="memory-budget__warn"><Icon name="alert" size={13} /> Over budget: the oldest unpinned entries are left out of prompts. Change the budget in Settings.</p> : null}
            </div>
            <MemoryPanel
              className="memory-panel"
              title="Notes"
              categories={categories}
              memories={memories}
              enabled
              category={category}
              onCategoryChange={setCategory}
              onCreate={create}
              onForget={forget}
              onUndo={undo}
              labels={{ pause: () => 'Pause is not available', resume: () => 'Resume is not available' }}
            />
          </>
        )}
      </div>
    </div>
  )
}
