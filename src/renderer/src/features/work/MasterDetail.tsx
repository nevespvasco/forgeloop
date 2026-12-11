import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import { Button } from '@/components/Button'
import { useSplitter } from '@/components/Splitter'
import './MasterDetail.css'

/** One width range for every list and detail pair, so Inbox and History split the same way. */
const SPLIT = { initial: 420, min: 320, max: 720 }

/**
 * j and k move focus across `[data-nav-item]`. A `ListRow` does not pass that attribute to its main button or link,
 * so it is put there as rows come and go.
 */
function useNavItems(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const root = ref.current
    if (!root) return
    const mark = (): void => {
      root.querySelectorAll('button.list-row__main:not([data-nav-item]), a.list-row__main:not([data-nav-item])').forEach((el) => el.setAttribute('data-nav-item', ''))
    }
    mark()
    const observer = new MutationObserver(mark)
    observer.observe(root, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [ref])
}

interface Props {
  /** Names the remembered splitter width. */
  name: string
  /** Narrow windows show the detail instead of the list while this is true. */
  hasDetail: boolean
  list: ReactNode
  detail: ReactNode
  listLabel: string
  detailLabel: string
  busy?: boolean
  listClassName?: string
  paneClassName?: string
}

/** A list on the left, the thing you picked on the right, a draggable edge between them; one pane at a time in a narrow window. */
export function MasterDetail({ name, hasDetail, list, detail, listLabel, detailLabel, busy, listClassName, paneClassName }: Props) {
  const split = useSplitter(name, SPLIT)
  const listRef = useRef<HTMLElement>(null)
  useNavItems(listRef)
  return (
    <div className="master-detail" data-detail={hasDetail || undefined} style={split.style}>
      <section ref={listRef} className={`master-detail__list${listClassName ? ` ${listClassName}` : ''}`} aria-label={listLabel} aria-busy={busy || undefined}>
        {list}
      </section>
      {split.handle}
      <section className={`master-detail__pane${paneClassName ? ` ${paneClassName}` : ''}`} aria-label={detailLabel}>
        {detail}
      </section>
    </div>
  )
}

/** The way back from the detail to the list. Only shown when the window is too narrow for both panes. */
export function BackLink({ onClick, children }: { onClick(): void; children: ReactNode }) {
  return (
    <span className="master-detail__back">
      <Button variant="link" icon="chevronLeft" onClick={onClick}>{children}</Button>
    </span>
  )
}
