import { useEffect, useState } from 'react'
import { cappedNote, ceilingProblem, type LimitCeilings } from '@shared/spend'
import { parseOptionalPositive } from '@/lib/budget'
import { TextInput } from './Fields'

interface LimitProps {
  id: string
  label: string
  value: number | undefined
  integer?: boolean
  placeholder: string
  prefix?: string
  onCommit(value: number | undefined): void
  /** A wider limit this one sits in (ADR-0058): a higher value is refused, and a saved one above it shows what applies. */
  ceilings?: LimitCeilings
}

/** Parses the box and refuses a value above the wider limit, with a message that names it. */
function parseWithin(text: string, options: { label: string; integer?: boolean; prefix?: string; ceilings?: LimitCeilings }): { ok: true; value: number | undefined } | { ok: false; error: string } {
  const parsed = parseOptionalPositive(text, options)
  if (!parsed.ok || !options.ceilings) return parsed
  const problem = ceilingProblem(options.integer && !options.prefix ? 'tokens' : 'cost', parsed.value, options.ceilings)
  return problem ? { ok: false, error: problem } : parsed
}

/** Optional positive number. Only a valid value (or an empty box = no limit) is saved; otherwise the message explains why not. */
export function LimitInput({ id, label, value, integer, placeholder, prefix, onCommit, ceilings }: LimitProps) {
  const [text, setText] = useState(value === undefined ? '' : String(value))
  const [error, setError] = useState<string>()
  const measure = integer && !prefix ? 'tokens' : 'cost'
  const note = ceilings ? cappedNote(measure, value, ceilings) : undefined

  useEffect(() => {
    const parsed = parseOptionalPositive(text, { label, integer })
    if (parsed.ok && parsed.value === value) return
    if (!parsed.ok) return // do not clobber what the user is still typing
    setText(value === undefined ? '' : String(value))
    // `text` is deliberately not a dependency: this only reacts to the saved value changing underneath us.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])

  return (
    <div className="limit">
      <div className="limit__control">
        {prefix ? <span className="limit__prefix" aria-hidden="true">{prefix}</span> : null}
        <TextInput
          id={id}
          className={`input--number${prefix ? ' limit__input--prefixed' : ''}`}
          inputMode="decimal"
          value={text}
          placeholder={placeholder}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => {
            setText(e.target.value)
            const parsed = parseWithin(e.target.value, { label, integer, prefix, ceilings })
            if (parsed.ok) {
              setError(undefined)
              if (parsed.value !== value) onCommit(parsed.value)
            } else {
              setError(parsed.error)
            }
          }}
        />
      </div>
      {error ? <p id={`${id}-error`} className="field__error" role="alert">{error}</p> : null}
      {!error && note ? <p className="field__hint field__hint--warning" role="note">{note}</p> : null}
    </div>
  )
}
