/** A small number in a pill: unread counts, open items. Zero renders nothing unless `showZero`. */
export function CountBadge({ count, label, showZero, tone = 'accent' }: { count: number; label?: string; showZero?: boolean; tone?: 'accent' | 'neutral' }) {
  if (count === 0 && !showZero) return null
  return (
    <span className={`count-badge count-badge--${tone}`} aria-label={label ?? `${count}`}>
      {count > 99 ? '99+' : count}
    </span>
  )
}
