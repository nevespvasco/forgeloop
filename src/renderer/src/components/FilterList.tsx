import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { filterByWords, LIST_FILTER_THRESHOLD, pinSelectedFirst } from '@/lib/listFilter'
import { pluralize } from '@/lib/format'
import { SearchField } from '@nevespvasco/dark-ui-kit'

interface Props<T> {
  items: readonly T[]
  getKey(item: T): string
  /** What the filter box matches against. */
  getText(item: T): string
  renderItem(item: T): ReactNode
  /** Accessible name of the list. */
  label: string
  noun: string
  nounPlural?: string
  /** Makes the count say how many are ticked and lists ticked items first. The order is set when the list appears and when the filter changes, never while you tick. */
  isSelected?(item: T): boolean
  /** The filter box appears above this many items. */
  threshold?: number
}

/**
 * A list built for many items: a filter box once there are more than a handful, a count, and a scroll area with a capped
 * height, so the page around it stays the same size however long the list gets.
 */
export function FilterList<T>({ items, getKey, getText, renderItem, label, noun, nounPlural, isSelected, threshold = LIST_FILTER_THRESHOLD }: Props<T>) {
  const [query, setQuery] = useState('')
  const filterable = items.length > threshold
  const selectedRef = useRef(isSelected)
  selectedRef.current = isSelected

  // Ticked items go first, but only when the list or the filter changes: a row must not move away from the pointer when ticked.
  const signature = items.map(getKey).join('\u0000')
  const shown = useMemo(() => {
    const matching = filterByWords(items, filterable ? query : '', getText)
    const selected = selectedRef.current
    return selected ? pinSelectedFirst(matching, selected) : matching
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, query, filterable])

  const listRef = useRef<HTMLUListElement>(null)
  const [more, setMore] = useState(false)
  const measure = (): void => {
    const el = listRef.current
    setMore(el !== null && el.scrollTop + el.clientHeight < el.scrollHeight - 2)
  }
  useEffect(() => {
    measure()
    const el = listRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [shown])

  const plural = nounPlural ?? `${noun}s`
  const ticked = isSelected ? items.filter(isSelected).length : 0
  const total = pluralize(items.length, noun, plural)
  const countText = [
    isSelected ? `${ticked} selected` : null,
    query.trim() ? `${shown.length} of ${total}` : total
  ].filter(Boolean).join(' · ')

  return (
    <div className="filter-list">
      {filterable ? (
        <div className="filter-list__bar">
          <SearchField aria-label={`Filter ${plural}`} placeholder={`Filter ${plural}`} value={query} onValueChange={setQuery} autoComplete="off" spellCheck={false} />
          <span className="filter-list__count" aria-live="polite">{countText}</span>
        </div>
      ) : null}
      {shown.length > 0 ? (
        <ul ref={listRef} className="filter-list__items" aria-label={label} data-more={more ? '' : undefined} onScroll={measure}>
          {shown.map((item) => <li key={getKey(item)}>{renderItem(item)}</li>)}
        </ul>
      ) : (
        <p className="filter-list__empty">
          No {noun} matches “{query.trim()}”.{' '}
          <button type="button" className="link-button" onClick={() => setQuery('')}>Clear the filter</button>
        </p>
      )}
    </div>
  )
}
