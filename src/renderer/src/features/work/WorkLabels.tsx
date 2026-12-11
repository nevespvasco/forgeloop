import { Badge } from '@/components/Badge'

/** An item's labels as badges. With `max`, the rest are counted ("+3") and named on hover. */
export function WorkLabels({ labels, max }: { labels: readonly string[]; max?: number }) {
  if (labels.length === 0) return null
  const shown = max === undefined ? labels : labels.slice(0, max)
  const rest = labels.slice(shown.length)
  return (
    <span className="work-labels">
      {shown.map((label) => <Badge key={label}>{label}</Badge>)}
      {rest.length > 0 ? <span className="work-labels__more" title={rest.join(', ')}>+{rest.length}</span> : null}
    </span>
  )
}
