import { Children, isValidElement, type ReactNode } from 'react'

interface Props {
  /** The facts, in order. Empty ones (`false`, `null`, `undefined`, `''`) are skipped, so a caller can write `cond && 'text'`. */
  items: readonly ReactNode[]
  /** Monospace, for ids and figures. */
  mono?: boolean
  /** Colour: faint (the default) or muted, for a line that matters a little more. */
  tone?: 'faint' | 'muted'
  className?: string
}

const present = (node: ReactNode): boolean => node !== false && node !== null && node !== undefined && node !== ''

/** A line of small facts joined by a dot ("a · b · c"): the one way to write metadata. The dots are decoration, hidden from screen readers. */
export function MetaRow({ items, mono, tone = 'faint', className }: Props) {
  const shown = Children.toArray(items.filter(present)).map((node, i) => (isValidElement(node) ? node : <span key={i}>{node}</span>))
  if (shown.length === 0) return null
  return (
    <span className={`meta-row meta-row--${tone}${mono ? ' mono' : ''}${className ? ` ${className}` : ''}`}>
      {shown.map((node, i) => (
        <span key={i} className="meta-row__item">
          {i > 0 ? <span className="meta-row__sep" aria-hidden="true">·</span> : null}
          {node}
        </span>
      ))}
    </span>
  )
}
