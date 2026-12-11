import { forwardRef, useEffect, useId, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'
import { FieldInput, FieldSelect, FieldTextarea, SegmentedControl as KitSegmentedControl, Switch as KitSwitch } from '@nevespvasco/dark-ui-kit'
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

interface ToggleSwitchProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'onClick' | 'children'> {
  checked: boolean
  onChange(checked: boolean): void
}

/** The kit's switch (Radix: role="switch", Space and Enter). Name it with `aria-label` or `aria-labelledby`. The `switch` class is a hook for layout rules. */
export function ToggleSwitch({ checked, onChange, className, ...rest }: ToggleSwitchProps) {
  return <KitSwitch checked={checked} onCheckedChange={onChange} className={`switch${className ? ` ${className}` : ''}`} {...rest} />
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
      <ToggleSwitch checked={checked} onChange={onChange} aria-labelledby={labelId} aria-describedby={description ? descriptionId : undefined} disabled={disabled} />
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

/** One of a few options, drawn as the kit's segmented track (its `md` and `lg` are the app's `sm` and `md` controls). The `segmented` class is a hook for layout rules. */
export function Segmented<V extends string>({ label, value, options, onChange, size = 'md' }: SegmentedProps<V>) {
  return (
    <KitSegmentedControl
      aria-label={label}
      variant="track"
      size={size === 'sm' ? 'md' : 'lg'}
      value={value}
      onValueChange={(next) => onChange(next as V)}
      options={options.map((option) => ({ value: option.value, label: option.label }))}
      className="segmented"
    />
  )
}

/**
 * The kit's native select (a real `<select>`, so the platform's list, type-ahead and `selectOption` all work).
 * The `select` class is a hook for layout rules (flex, width) and sits on the box the kit puts around the select;
 * a `className` passed here styles the select itself.
 */
export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <FieldSelect className={`input${className ? ` ${className}` : ''}`} wrapperClassName="select-wrap select" {...rest}>
      {children}
    </FieldSelect>
  )
}

interface TextInputProps extends InputHTMLAttributes<HTMLInputElement> {
  /** Code, paths and identifiers: the mono face. */
  mono?: boolean
}

/** A single-line text field, the kit's. Name it with a `Field` label or `aria-label`. `input` is a hook for layout rules. */
export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput({ mono, className, ...rest }, ref) {
  return <FieldInput ref={ref} className={`input${mono ? ' input--mono' : ''}${className ? ` ${className}` : ''}`} {...rest} />
})

interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  mono?: boolean
}

/** A multi-line text field, the kit's. */
export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea({ mono, className, ...rest }, ref) {
  return <FieldTextarea ref={ref} className={`input input--area${mono ? ' input--mono' : ''}${className ? ` ${className}` : ''}`} {...rest} />
})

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
    <TextInput
      id={id}
      className="input--number"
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
