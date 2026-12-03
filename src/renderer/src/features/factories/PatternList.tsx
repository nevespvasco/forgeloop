import { useState, type ReactNode } from 'react'
import { Button, IconButton } from '@/components/Button'

interface Props {
  label: string
  patterns: readonly string[]
  placeholder: string
  onChange(patterns: string[]): void
  /** Extra content after a pattern, such as a badge. */
  decorate?(pattern: string): ReactNode
}

/** Editable list of path patterns (files, folders or simple globs). */
export function PatternList({ label, patterns, placeholder, onChange, decorate }: Props) {
  const [draft, setDraft] = useState('')

  const add = (): void => {
    const value = draft.trim()
    if (value && !patterns.includes(value)) onChange([...patterns, value])
    setDraft('')
  }

  return (
    <div className="pattern-list">
      <span className="field__label" id={`pl-${label}`}>{label}</span>
      {patterns.length > 0 ? (
        <ul className="pattern-list__items" aria-labelledby={`pl-${label}`}>
          {patterns.map((pattern) => (
            <li key={pattern} className="pattern-list__item">
              <code className="truncate">{pattern}</code>
              {decorate?.(pattern)}
              <IconButton icon="x" size="sm" label={`Remove ${pattern}`} onClick={() => onChange(patterns.filter((p) => p !== pattern))} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="field__hint">None yet.</p>
      )}
      <div className="row">
        <input
          className="input input--mono"
          aria-label={`Add to ${label}`}
          placeholder={placeholder}
          value={draft}
          spellCheck={false}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              add()
            } else if (e.key === 'Escape' && draft) {
              e.stopPropagation()
              setDraft('')
            }
          }}
        />
        <Button size="sm" icon="plus" disabled={draft.trim() === ''} onClick={add}>Add</Button>
      </div>
    </div>
  )
}
