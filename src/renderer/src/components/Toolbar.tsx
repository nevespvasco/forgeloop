import type { ReactNode } from 'react'
import { pluralize } from '@/lib/format'

/** A row of controls above a list: filters and search on the left, `end` (a count, a button) pushed to the right. */
export function Toolbar({ children, end, className, label }: { children: ReactNode; end?: ReactNode; className?: string; label?: string }) {
  return (
    <div className={`toolbar${className ? ` ${className}` : ''}`} role={label ? 'group' : undefined} aria-label={label}>
      {children}
      {end ? <div className="toolbar__end">{end}</div> : null}
    </div>
  )
}

/** "12 factories" or "3 of 12 factories": one wording for every filtered list, announced politely when it changes. */
export function ResultCount({ count, total, noun, plural }: { count: number; total?: number; noun: string; plural?: string }) {
  const many = plural ?? `${noun}s`
  const text = total !== undefined && total !== count ? `${count} of ${pluralize(total, noun, many)}` : pluralize(count, noun, many)
  return <span className="result-count muted" aria-live="polite">{text}</span>
}
