import type { ReactNode } from 'react'
import { CopyButton } from './CopyButton'

interface Props {
  children: string
  /** A short caption above the block ("Command", "Prompt"). */
  label?: string
  /** Scroll after this height. Defaults to about 20 lines. */
  maxHeight?: 'sm' | 'md' | 'lg' | 'none'
  /** Show a copy button; the text copied is `children`. */
  copy?: boolean
  /** Shown when `children` is empty. */
  empty?: ReactNode
  className?: string
}

/** Preformatted text on a sunken surface: one padding, one scroll height, one copy button. */
export function CodeBlock({ children, label, maxHeight = 'md', copy, empty = 'Nothing to show', className }: Props) {
  const isEmpty = children.trim() === ''
  return (
    <div className={`code-block code-block--${maxHeight}${className ? ` ${className}` : ''}`}>
      {label || copy ? (
        <div className="code-block__bar">
          {label ? <span className="code-block__label">{label}</span> : null}
          {copy && !isEmpty ? <CopyButton text={children} label={label ? `Copy ${label.toLowerCase()}` : 'Copy'} /> : null}
        </div>
      ) : null}
      {isEmpty ? <p className="code-block__empty faint">{empty}</p> : <pre className="code-block__text" tabIndex={0}>{children}</pre>}
    </div>
  )
}
