import { useEffect, useState } from 'react'
import { parseOptionalPositive } from '@/lib/budget'

interface LimitProps {
  id: string
  label: string
  value: number | undefined
  integer?: boolean
  placeholder: string
  prefix?: string
  onCommit(value: number | undefined): void
}

/** Optional positive number. Only a valid value (or an empty box = no limit) is saved; otherwise the message explains why not. */
export function LimitInput({ id, label, value, integer, placeholder, prefix, onCommit }: LimitProps) {
  const [text, setText] = useState(value === undefined ? '' : String(value))
  const [error, setError] = useState<string>()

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
        <input
          id={id}
          className={`input input--number${prefix ? ' limit__input--prefixed' : ''}`}
          inputMode="decimal"
          value={text}
          placeholder={placeholder}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => {
            setText(e.target.value)
            const parsed = parseOptionalPositive(e.target.value, { label, integer })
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
    </div>
  )
}
