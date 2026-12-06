import { useId, type KeyboardEvent } from 'react'

export interface Choice<V extends string> {
  value: V
  label: string
  description: string
}

interface Props<V extends string> {
  label: string
  value: V
  options: readonly Choice<V>[]
  onChange(value: V): void
}

/** A few mutually exclusive choices that each need a sentence of explanation. Arrow keys move the choice. */
export function ChoiceCards<V extends string>({ label, value, options, onChange }: Props<V>) {
  const name = useId()
  const onKeyDown = (event: KeyboardEvent): void => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    event.preventDefault()
    const i = options.findIndex((o) => o.value === value)
    const next = options[(i + step + options.length) % options.length]
    if (!next) return
    onChange(next.value)
    requestAnimationFrame(() => document.getElementById(`${name}-${next.value}`)?.focus())
  }
  return (
    <div className="choices" role="radiogroup" aria-label={label} onKeyDown={onKeyDown}>
      {options.map((option) => (
        <button
          key={option.value}
          id={`${name}-${option.value}`}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          tabIndex={option.value === value ? 0 : -1}
          className="choice"
          onClick={() => onChange(option.value)}
        >
          <span className="choice__label">{option.label}</span>
          <span className="choice__description">{option.description}</span>
        </button>
      ))}
    </div>
  )
}
