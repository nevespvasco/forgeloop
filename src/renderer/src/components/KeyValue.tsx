import type { ReactNode } from 'react'

interface Item {
  label: string
  value: ReactNode
  mono?: boolean
}

interface Props {
  items: readonly Item[]
  /** `grid`: labels in a column on the left. `inline`: label above value, laid out in a row. */
  layout?: 'grid' | 'inline'
  'aria-label'?: string
  className?: string
}

/** Facts as a definition list: label and value pairs with one look everywhere. Empty values are skipped. */
export function KeyValue({ items, layout = 'grid', className, ...aria }: Props) {
  const shown = items.filter((i) => i.value !== undefined && i.value !== null && i.value !== false && i.value !== '')
  if (shown.length === 0) return null
  return (
    <dl className={`key-value key-value--${layout}${className ? ` ${className}` : ''}`} {...aria}>
      {shown.map((item) => (
        <div key={item.label} className="key-value__pair">
          <dt>{item.label}</dt>
          <dd className={item.mono ? 'mono' : undefined}>{item.value}</dd>
        </div>
      ))}
    </dl>
  )
}
