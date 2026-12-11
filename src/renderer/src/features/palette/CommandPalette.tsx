import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api } from '@/api'
import { StatusIcon } from '@/components/Badge'
import { Overline } from '@/components/Bits'
import { EmptyState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { Kbd } from '@/components/Kbd'
import { MetaRow } from '@/components/MetaRow'
import { Modal } from '@/components/Modal'
import { RelativeTime } from '@/components/RelativeTime'
import { excerpt, formatCost, formatRelative } from '@/lib/format'
import { navigate } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { useUi } from '@/state/ui'
import { scoreMatch, useContextCommands, useStaticCommands, type PaletteGroup, type PaletteItem } from './commands'
import './palette.css'

const GROUP_ORDER: PaletteGroup[] = ['Here', 'Actions', 'Factories', 'Runs', 'Go to']

export function CommandPalette() {
  const open = useUi((s) => s.paletteOpen)
  const mode = useUi((s) => s.paletteMode)
  const close = useUi((s) => s.closePalette)
  const allFactories = useCatalog((s) => s.factories.data)
  const factories = useMemo(() => allFactories.filter((f) => f.archivedAt === undefined), [allFactories])
  const staticCommands = useStaticCommands()
  const contextCommands = useContextCommands()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [recentRuns, setRecentRuns] = useState<PaletteItem[]>([])
  const [runsFailed, setRunsFailed] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const listId = useId()

  useEffect(() => {
    if (!open) return
    setQuery('')
    setActive(0)
    setRunsFailed(false)
    if (mode !== 'all') return
    let cancelled = false
    api.runs
      .list({ limit: 12 })
      .then((runs) => {
        if (cancelled) return
        setRecentRuns(
          runs.map((run) => {
            const cost = formatCost(run.usage)
            return {
              id: `run-${run.id}`,
              title: `${run.factoryName}: ${excerpt(run.input, 60) || 'Untitled task'}`,
              group: 'Runs' as const,
              icon: 'history' as const,
              leading: <StatusIcon status={run.status} />,
              detail: [formatRelative(run.startedAt), cost].filter(Boolean).join(' · '),
              meta: <MetaRow tone="faint" items={[<RelativeTime key="at" at={run.startedAt} />, cost]} />,
              run: () => navigate({ page: 'history', runId: run.id })
            }
          })
        )
      })
      .catch(() => {
        if (cancelled) return
        setRecentRuns([])
        setRunsFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [open, mode])

  const items = useMemo<PaletteItem[]>(() => {
    const factoryItems = factories.map<PaletteItem>((f) =>
      mode === 'run-factory'
        ? {
            id: `run-${f.id}`,
            title: `Run ${f.name}`,
            group: 'Factories',
            icon: 'play',
            detail: f.description,
            run: () => navigate({ page: 'factory', id: f.id, tab: 'task' })
          }
        : {
            id: `open-${f.id}`,
            title: `Open ${f.name}`,
            group: 'Factories',
            icon: 'layers',
            detail: f.description,
            keywords: 'factory workflow',
            run: () => navigate({ page: 'factory', id: f.id, tab: 'task' })
          }
    )
    const pool = mode === 'run-factory' ? factoryItems : [...contextCommands, ...staticCommands, ...factoryItems, ...recentRuns]
    const scored = pool
      .map((item) => ({ item, score: query.trim() ? scoreMatch(query, `${item.title} ${item.keywords ?? ''} ${item.detail ?? ''}`) : 0 }))
      .filter((s) => s.score >= 0)
    scored.sort(
      (a, b) =>
        (query.trim() ? a.score - b.score : 0) ||
        GROUP_ORDER.indexOf(a.item.group) - GROUP_ORDER.indexOf(b.item.group)
    )
    return scored.map((s) => s.item)
  }, [contextCommands, factories, mode, query, recentRuns, staticCommands])

  useEffect(() => setActive(0), [query])
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active])
  // One highlight that slides to the active row; the row itself stays transparent once it is measured.
  const [hl, setHl] = useState<{ top: number; height: number } | null>(null)
  useLayoutEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')
    setHl(el ? { top: el.offsetTop + (el.offsetParent instanceof HTMLElement && el.offsetParent !== listRef.current ? el.offsetParent.offsetTop : 0), height: el.offsetHeight } : null)
  }, [active, items])

  const execute = (item: PaletteItem | undefined): void => {
    if (!item) return
    close()
    // Run after the modal released focus so follow-up dialogs can take it.
    window.setTimeout(item.run, 0)
  }

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive((a) => Math.min(a + 1, items.length - 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((a) => Math.max(a - 1, 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      execute(items[active])
    }
  }

  return (
    <Modal open={open} onClose={close} title="Command palette" size="lg" variant="palette" initialFocus={inputRef}>
      <div className="palette" onKeyDown={onKeyDown}>
        <div className="palette__input">
          <Icon name="search" size={18} />
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={items[active] ? `${listId}-${active}` : undefined}
            aria-autocomplete="list"
            aria-label={mode === 'run-factory' ? 'Run which factory?' : 'Type a command or search'}
            placeholder={mode === 'run-factory' ? 'Run which factory?' : 'Type a command, factory or page…'}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Kbd shortcut="Escape" />
        </div>
        <ul ref={listRef} id={listId} role="listbox" aria-label="Results" className="palette__list">
          {items.length === 0 ? (
            <li className="palette__empty" role="presentation">
              {query.trim() ? `No matches for “${query}”` : mode === 'run-factory' ? 'No factories yet. Create one first (Ctrl/⌘+N).' : 'Nothing to show yet.'}
            </li>
          ) : null}
          {hl ? <li className="palette__hl" role="presentation" aria-hidden="true" style={{ transform: `translateY(${hl.top}px)`, height: hl.height }} /> : null}
          {items.map((item, i) => (
            <li key={item.id} role="presentation">
              {i === 0 || items[i - 1]?.group !== item.group ? <div className="palette__group" role="presentation"><Overline as="span">{item.group}</Overline></div> : null}
              <div
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                className={`palette__item${i === active ? ' is-active' : ''}`}
                onMouseMove={() => setActive(i)}
                onClick={() => execute(item)}
              >
                {item.leading ?? <Icon name={item.icon} />}
                <span className="palette__title truncate">{item.title}</span>
                {item.meta || item.detail ? <span className="palette__detail truncate">{item.meta ?? item.detail}</span> : null}
                {item.shortcut ? <Kbd shortcut={item.shortcut} /> : null}
              </div>
            </li>
          ))}
          {runsFailed ? (
            <li role="presentation" className="palette__note">
              <EmptyState inline title="Recent runs could not be loaded." />
            </li>
          ) : null}
        </ul>
      </div>
    </Modal>
  )
}
