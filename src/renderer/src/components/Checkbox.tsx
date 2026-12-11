import { useEffect, useRef, type ReactNode } from 'react'

interface Props {
  checked: boolean
  onChange(checked: boolean): void
  /** The visible name. Omit it and pass `aria-label` for a box that sits in a row with its own text. */
  label?: ReactNode
  /** One line under the label. */
  description?: ReactNode
  /** Badges or a button at the end of the row. */
  trailing?: ReactNode
  /** Some, but not all, of a group: shown as a dash. */
  mixed?: boolean
  disabled?: boolean
  'aria-label'?: string
  className?: string
}

/** A tick box, optionally with a title, a line of description and trailing badges: the one checkbox of the app. */
export function Checkbox({ checked, onChange, label, description, trailing, mixed, disabled, className, ...aria }: Props) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!mixed
  }, [mixed])
  return (
    <label className={`checkbox${disabled ? ' checkbox--disabled' : ''}${className ? ` ${className}` : ''}`}>
      <input ref={ref} type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} aria-checked={mixed ? 'mixed' : checked} {...aria} />
      {label || description ? (
        <span className="checkbox__text">
          {label ? <span className="checkbox__label">{label}</span> : null}
          {description ? <span className="checkbox__description">{description}</span> : null}
        </span>
      ) : null}
      {trailing ? <span className="checkbox__trailing">{trailing}</span> : null}
    </label>
  )
}
