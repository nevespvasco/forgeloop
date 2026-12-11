import type { ReactNode } from 'react'

interface Props {
  /** `<thead>` and `<tbody>`: the caller writes the rows, the table supplies the look. */
  children: ReactNode
  'aria-label'?: string
  /** Header stays visible while the body scrolls. */
  sticky?: boolean
  /** Tighter rows, for logs and long comparisons. */
  dense?: boolean
  className?: string
}

/** A table with one header style, one row height and a bottom edge, for figures that line up in columns. Numeric cells take `className="num"`. */
export function DataTable({ children, sticky, dense, className, ...aria }: Props) {
  return (
    <table className={`data-table${sticky ? ' data-table--sticky' : ''}${dense ? ' data-table--dense' : ''}${className ? ` ${className}` : ''}`} {...aria}>
      {children}
    </table>
  )
}
