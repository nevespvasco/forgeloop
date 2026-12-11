import { useEffect, useMemo, useRef, useState } from 'react'
import { EmptyState } from '@/components/EmptyState'
import { Segmented } from '@/components/Fields'
import { Meter } from '@/components/Meter'
import { Modal } from '@/components/Modal'
import { SearchInput } from '@/components/SearchInput'
import { ResultCount, Toolbar } from '@/components/Toolbar'
import { Tooltip } from '@/components/Tooltip'
import { filterDockRows, sliceWindow, type DockFilter, type DockRow } from '@/lib/allowance'
import { navigate } from '@/lib/router'
import './shell.css'

/** Every row is this tall, which is what lets the list draw only the rows in view. */
const ROW_HEIGHT = 52
const FALLBACK_VIEWPORT = 384
const FILTERS: readonly { value: DockFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'close', label: 'Close' },
  { value: 'over', label: 'Used up' }
]

/**
 * Every provider with an allowance, searchable and filterable, for people with many. Only the rows in view are drawn, so a
 * thousand providers cost the same as ten; the arrow keys, Home and End move through the whole list, not just what is drawn.
 */
export function AllowanceList({ open, onClose, rows }: { open: boolean; onClose(): void; rows: readonly DockRow[] }) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<DockFilter>('all')
  const shown = useMemo(() => filterDockRows(rows, query, filter), [rows, query, filter])

  const viewport = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [height, setHeight] = useState(FALLBACK_VIEWPORT)
  const [active, setActive] = useState(0)
  const [focusActive, setFocusActive] = useState(false)

  // Each time the list opens it starts clean, as the full list.
  useEffect(() => {
    if (!open) return
    setQuery('')
    setFilter('all')
  }, [open])

  // A new search or filter starts at the top.
  useEffect(() => {
    setActive(0)
    setScrollTop(0)
    if (viewport.current) viewport.current.scrollTop = 0
  }, [query, filter, open])

  useEffect(() => {
    if (open && viewport.current) setHeight(viewport.current.clientHeight || FALLBACK_VIEWPORT)
  }, [open, shown.length])

  // Moving with the keys can land on a row that is not drawn yet: scroll to it first, then focus it once it is.
  useEffect(() => {
    if (!focusActive) return
    viewport.current?.querySelector<HTMLElement>('[data-active="true"]')?.focus()
    setFocusActive(false)
  }, [focusActive, scrollTop])

  const slice = sliceWindow(shown.length, scrollTop, height, ROW_HEIGHT)
  const move = (to: number): void => {
    const next = Math.min(shown.length - 1, Math.max(0, to))
    const el = viewport.current
    if (el) {
      const top = next * ROW_HEIGHT
      if (top < el.scrollTop) el.scrollTop = top
      else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_HEIGHT - el.clientHeight
      setScrollTop(el.scrollTop)
    }
    setActive(next)
    setFocusActive(true)
  }
  const onKeyDown = (event: React.KeyboardEvent): void => {
    const keys: Record<string, number> = { ArrowDown: active + 1, ArrowUp: active - 1, PageDown: active + 8, PageUp: active - 8, Home: 0, End: shown.length - 1 }
    const to = keys[event.key]
    if (to === undefined || shown.length === 0) return
    event.preventDefault()
    move(to)
  }
  const activeDrawn = active >= slice.start && active < slice.end

  const choose = (): void => {
    onClose()
    navigate({ page: 'settings', section: 'providers' })
  }

  return (
    <Modal open={open} onClose={onClose} title="Provider allowance" description={`${rows.length.toLocaleString()} providers, the closest to their limit first.`} size="lg">
      <div className="allowance-list">
        <Toolbar className="allowance-list__toolbar" end={<ResultCount count={shown.length} total={rows.length} noun="provider" />}>
          <SearchInput value={query} onChange={setQuery} placeholder="Search providers" aria-label="Search providers" data-autofocus />
          <Segmented size="sm" label="Show" value={filter} options={FILTERS} onChange={(next) => setFilter(next)} />
        </Toolbar>
        {shown.length === 0 ? (
          <EmptyState icon="search" title="No providers match" description={query ? `Nothing is called “${query}” with this filter.` : 'Nothing is close to its limit.'} />
        ) : (
          <div
            ref={viewport}
            className="allowance-list__viewport"
            role="list"
            aria-label="Providers"
            tabIndex={activeDrawn ? -1 : 0}
            onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
            onKeyDown={onKeyDown}
          >
            <div className="allowance-list__spacer" style={{ height: slice.height }}>
              <div className="allowance-list__rows" style={{ transform: `translateY(${slice.offset}px)` }}>
                {shown.slice(slice.start, slice.end).map((row, i) => {
                  const index = slice.start + i
                  return (
                    <div key={row.providerId} role="listitem" aria-setsize={shown.length} aria-posinset={index + 1} style={{ height: ROW_HEIGHT }}>
                      <Tooltip label={row.detail} side="top">
                        <button type="button" className={`allowance-row allowance-row--${row.level}`} tabIndex={index === active ? 0 : -1} data-active={index === active} onClick={choose} onFocus={() => setActive(index)}>
                          <span className="allowance-row__name">{row.name}</span>
                          <span className="allowance-row__text">{row.text}</span>
                          <Meter size="sm" label={`${row.name}: ${row.text}`} ratio={row.ratio} level={row.level} valueText={`${Math.round((row.ratio ?? 0) * 100)}% used`} />
                        </button>
                      </Tooltip>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
