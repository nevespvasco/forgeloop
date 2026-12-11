import type { InputHTMLAttributes } from 'react'

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'type'> {
  value: string
  onChange(value: string): void
  /** Monospace, for paths, commands and ids. On by default: every field of the device and web editors holds one. */
  mono?: boolean
  invalid?: boolean
}

/** A single-line text box that hands back the text, not the event. Pair it with a `Field` (which supplies `id`). */
export function TextInput({ value, onChange, mono = true, invalid, className, ...rest }: Props) {
  return (
    <input
      type="text"
      spellCheck={false}
      autoComplete="off"
      {...rest}
      className={`input${mono ? ' input--mono' : ''}${className ? ` ${className}` : ''}`}
      value={value}
      aria-invalid={invalid ? true : undefined}
      onChange={(e) => onChange(e.target.value)}
    />
  )
}
