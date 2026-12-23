import { useState, type ReactNode } from 'react'
import { Resizable, ResizableHandle, ResizablePanel } from 'aifactory-ui'
import { prefKey } from '@/lib/storageKeys'
import { parseWidth } from '@/lib/splitter'
import { Button } from './Button'

interface SplitViewProps {
  /** Remembers the width on this machine. */
  name: string
  /** The left pane, usually a list. It scrolls on its own. */
  children: ReactNode
  /** The right pane. Without it the left one takes the whole width. */
  detail?: ReactNode
  /** Names the right pane. */
  detailLabel: string
  /** Goes back to the list where only one pane fits. Without it (a pane that is always open) the two are stacked instead. */
  onBack?: () => void
  /** Width of the right pane to start with, in percent. */
  initial?: number
}

/**
 * Two panes that fill the page: a list and what is selected in it (the kit's `Resizable`). Both stay mounted whatever the width, so
 * text being typed survives a resize; under 56rem CSS shows one at a time, or stacks them when nothing can be gone back to.
 */
export function SplitView({ name, children, detail, detailLabel, onBack, initial = 42 }: SplitViewProps) {
  const key = prefKey(`pane.${name}`)
  const [size, setSize] = useState(() => {
    try {
      return parseWidth(window.localStorage.getItem(key), 25, 75, initial)
    } catch {
      return initial
    }
  })
  const open = detail !== undefined && detail !== null && detail !== false
  const save = (sizes: number[]): void => {
    try {
      window.localStorage.setItem(key, String(Math.round(sizes[1] ?? initial)))
    } catch {
      // Storage can be unavailable; the width then lasts until the view closes.
    }
  }
  return (
    <div className={`split${open ? ' split--open' : ''}${onBack ? '' : ' split--stack'}`}>
      <Resizable sizes={open ? [100 - size, size] : [100, 0]} onSizesChange={(next) => setSize(next[1] ?? initial)} onLayout={save}>
        <ResizablePanel key="list" minSize={25} className="split__list">{children}</ResizablePanel>
        <ResizableHandle key="handle" className="split__handle" aria-label="Resize the panes" disabled={!open} />
        <ResizablePanel key="detail" minSize={open ? 25 : 0} className="split__detail" role="region" aria-label={detailLabel}>
          {open && onBack ? <div className="split__back"><Button size="sm" variant="ghost" icon="chevronLeft" onClick={onBack}>Back</Button></div> : null}
          {open ? detail : null}
        </ResizablePanel>
      </Resizable>
    </div>
  )
}
