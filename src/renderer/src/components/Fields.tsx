import { useEffect, useId, useState, type ReactNode, type SelectHTMLAttributes } from 'react'
import { InfoTip } from './InfoTip'

interface FieldProps {
  label: string
  /** Helper text, shown in a tooltip next to the label (and read by screen readers as the control's description). */
  hint?: string
  /** A longer explanation, shown in the same tooltip. */
  info?: string
  error?: string
  /** Receives the generated id so the label is bound to the control. */
  children(id: string): ReactNode
  className?: string
}

export function Field({ label, hint, info, error, children, className }: FieldProps) {
  const id = useId()
  const noteId = `${id}-note`
  const hasNote = !!(error || hint)
  const tip = [hint, info].filter(Boolean).join(' ')
  // The control is rendered by the caller, so the link to its hint or error is made here, once it exists.
  // The caller may have set its own aria-describedby (an input's own error): add to it, never replace it.
  useEffect(() => {
    const control = document.getElementById(id)
    if (!control) return
    const others = (control.getAttribute('aria-describedby') ?? '').split(/\s+/).filter((token) => token && token !== noteId)
    const next = hasNote ? [...others, noteId] : others
    if (next.length > 0) control.setAttribute('aria-describedby', next.join(' '))
    else control.removeAttribute('aria-describedby')
    if (error) control.setAttribute('aria-invalid', 'true')
    else if (control.getAttribute('aria-invalid') === 'true' && !hasNote) control.removeAttribute('aria-invalid')
  }, [id, noteId, hasNote, error])
  return (
    <div className={`field${className ? ` ${className}` : ''}`}>
      {tip ? (
        <div className="field__head">
          <label className="field__label" htmlFor={id}>{label}</label>
          <InfoTip text={tip} topic={label} />
        </div>
      ) : (
        <label className="field__label" htmlFor={id}>{label}</label>
      )}
      {children(id)}
      {error ? <p id={noteId} className="field__error" role="alert">{error}</p> : hint ? <span id={noteId} className="sr-only">{hint}</span> : null}
    </div>
  )
}

interface SwitchProps {
  checked: boolean
  onChange(checked: boolean): void
  label: string
  /** Helper text, shown in a tooltip next to the label. */
  description?: string
  /** A longer explanation, shown in the same tooltip. */
  info?: string
  disabled?: boolean
  /** Show the description under the label instead of keeping it in the tooltip and for screen readers only. */
  showDescription?: boolean
}

/** The switch itself, with no row around it: for a card or a list row that already shows what it turns on. Name it with `aria-label` or `aria-labelledby`. */
export function SwitchControl({ checked, onChange, disabled, busy, ...aria }: { checked: boolean; onChange(checked: boolean): void; disabled?: boolean; busy?: boolean; 'aria-label'?: string; 'aria-labelledby'?: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-busy={busy || undefined} disabled={disabled} className="switch" onClick={() => onChange(!checked)} {...aria}>
      <span className="switch__thumb" />
    </button>
  )
}

/** A label over a group of controls that are not one input (a Segmented, a set of tick boxes): a fieldset with a legend. */
export function FieldGroup({ legend, hint, info, error, children, className }: { legend: string; hint?: string; info?: string; error?: string; children: ReactNode; className?: string }) {
  const tip = [hint, info].filter(Boolean).join(' ')
  return (
    <fieldset className={`field field--group${className ? ` ${className}` : ''}`}>
      <legend className="field__head">
        <span className="field__label">{legend}</span>
        {tip ? <InfoTip text={tip} topic={legend} /> : null}
      </legend>
      {children}
      {error ? <p className="field__error" role="alert">{error}</p> : null}
    </fieldset>
  )
}

export function Switch({ checked, onChange, label, description, info, disabled, showDescription }: SwitchProps) {
  const labelId = useId()
  const descriptionId = useId()
  return (
    <div className="switch-row">
      <div className="switch-row__text">
        <span className="switch-row__title">
          <span id={labelId} className="switch-row__label">{label}</span>
          {(description && !showDescription) || info ? <InfoTip text={[showDescription ? undefined : description, info].filter(Boolean).join(' ')} topic={label} /> : null}
        </span>
        {description ? <span id={descriptionId} className={showDescription ? 'switch-row__description' : 'sr-only'}>{description}</span> : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={description ? descriptionId : undefined}
        disabled={disabled}
        className="switch"
        onClick={() => onChange(!checked)}
      >
        <span className="switch__thumb" />
      </button>
    </div>
  )
}

interface SegmentedProps<V extends string> {
  label: string
  value: V
  options: readonly { value: V; label: string }[]
  onChange(value: V): void
  size?: 'sm' | 'md'
}

export function Segmented<V extends string>({ label, value, options, onChange, size = 'md' }: SegmentedProps<V>) {
  return (
    <div className={`segmented segmented--${size}`} role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          className="segmented__option"
          onClick={() => onChange(option.value)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
            e.preventDefault()
            const i = options.findIndex((o) => o.value === value)
            const next = options[(i + (e.key === 'ArrowRight' ? 1 : options.length - 1)) % options.length]
            if (next) onChange(next.value)
          }}
          tabIndex={option.value === value ? 0 : -1}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={`input select${className ? ` ${className}` : ''}`} {...rest}>
      {children}
    </select>
  )
}

interface NumberFieldProps {
  value: number
  onCommit(value: number): void
  min: number
  max: number
  step?: number
  id?: string
  'aria-label'?: string
}

/** Numeric input that lets the user clear and retype, committing a clamped value on blur or Enter. */
export function NumberField({ value, onCommit, min, max, step = 1, id, ...aria }: NumberFieldProps) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = (): void => {
    const parsed = Number(text)
    if (text.trim() === '' || !Number.isFinite(parsed)) {
      setText(String(value))
      return
    }
    const clamped = Math.min(max, Math.max(min, Math.round(parsed / step) * step))
    setText(String(clamped))
    if (clamped !== value) onCommit(clamped)
  }
  return (
    <input
      id={id}
      className="input input--number"
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      step={step}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
        else if (e.key === 'Escape') setText(String(value))
      }}
      {...aria}
    />
  )
}
