import { useEffect, useState, type ReactNode } from 'react'
import { FieldInput, FormField } from 'aifactory-ui'
import type { EditionProjectConfig } from '@autopilot/shared/types'
import { parseBounded } from '../../lib/setup'

/** What every tab of a project's setup is given: the config being edited, and a way to change part of it. */
export interface TabProps {
  config: EditionProjectConfig
  patch(next: Partial<EditionProjectConfig>): void
}

/** Fields inside a panel, side by side when there is room. */
export function Fields({ children }: { children: ReactNode }) {
  return <div className="ap-fields">{children}</div>
}

/** A whole number with a range. What is typed stays as typed; only a number inside the range reaches the form, and leaving the box puts the last one back. */
export function NumberField({ label, hint, value, min, max, placeholder, onChange }: { label: string; hint: ReactNode; value: number | null; min: number; max: number; placeholder?: string; onChange(next: number | null): void }) {
  const shown = value === null ? '' : String(value)
  const [text, setText] = useState(shown)
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    if (!editing) setText(shown)
  }, [shown, editing])
  const empty = text.trim() === ''
  const n = Number(text)
  const wrong = empty ? placeholder === undefined : !Number.isInteger(n) || n < min || n > max
  return (
    <FormField label={label} hint={hint} error={wrong ? `A whole number from ${min} to ${max}${placeholder === undefined ? '' : ', or empty'}.` : undefined}>
      <FieldInput
        inputMode="numeric"
        placeholder={placeholder}
        value={text}
        onFocus={() => setEditing(true)}
        onBlur={() => {
          setEditing(false)
          if (wrong && !empty) onChange(parseBounded(text, min, max, value ?? min))
        }}
        onChange={(e) => {
          setText(e.target.value)
          const next = e.target.value.trim()
          if (next === '') return placeholder === undefined ? undefined : onChange(null)
          const number = Number(next)
          if (Number.isInteger(number) && number >= min && number <= max) onChange(number)
        }}
      />
    </FormField>
  )
}
