import { useId, useState, type ReactNode } from 'react'
import { TagInput } from 'aifactory-ui'
import { Button, IconButton } from '@/components/Button'
import { CHIP_LIMIT } from '@/lib/listFilter'
import { splitPatterns } from '@/lib/patterns'
import { TextInput } from '@/components/Fields'
import { useWarnUnsaved } from '@/features/settings/unsaved'

interface Props {
  label: string
  patterns: readonly string[]
  placeholder: string
  onChange(patterns: string[]): void
  /** Extra content after a pattern, such as a badge. */
  decorate?(pattern: string): ReactNode
  /** Replaces "None yet." when the list is empty and that means something (for example, nothing is sent to the model). */
  emptyHint?: ReactNode
  /** Commas and new lines separate several patterns in one go. Off for commands, which can contain commas. */
  multi?: boolean
}

/** Editable list of path patterns (files, folders or simple globs). */
export function PatternList({ label, patterns, placeholder, onChange, decorate, emptyHint, multi }: Props) {
  // A list where commas and new lines separate entries, and where nothing is added after an entry, is the kit's tag input.
  if (multi && !decorate) {
    return (
      <TagInput
        className="pattern-list pattern-list--tags"
        label={label}
        value={[...patterns]}
        onValueChange={onChange}
        placeholder={placeholder}
        hint={patterns.length === 0 ? (emptyHint ?? 'None yet.') : undefined}
        labels={{ added: label, remove: (tag) => `Remove ${tag}` }}
      />
    )
  }
  return <PatternListFree label={label} patterns={patterns} placeholder={placeholder} onChange={onChange} decorate={decorate} emptyHint={emptyHint} multi={multi} />
}

/** The same list for entries that may hold commas (commands) or carry a badge: a text box and an Add button. */
function PatternListFree({ label, patterns, placeholder, onChange, decorate, emptyHint, multi }: Props) {
  const [draft, setDraft] = useState('')
  const [note, setNote] = useState<string>()
  const [expanded, setExpanded] = useState(false)
  const labelId = useId()
  useWarnUnsaved(draft, `“${draft.trim()}” (${label})`)

  /** Commas and new lines separate patterns, so a pasted list becomes one entry each. */
  const add = (): void => {
    const entered = multi ? splitPatterns(draft) : draft.trim() ? [draft.trim()] : []
    const fresh = entered.filter((p) => !patterns.includes(p))
    if (fresh.length > 0) {
      onChange([...patterns, ...fresh])
      // What was just added is never hidden behind “Show all”.
      setExpanded(true)
    }
    setNote(entered.length > 0 && fresh.length === 0 ? (entered.length === 1 ? 'Already in the list.' : 'All of those are already in the list.') : undefined)
    setDraft('')
  }

  return (
    <div className="pattern-list">
      <span className="field__label" id={labelId}>{label}</span>
      {patterns.length > 0 ? (
        <ul className="pattern-list__items" aria-labelledby={labelId}>
          {(expanded ? patterns : patterns.slice(0, CHIP_LIMIT)).map((pattern) => (
            <li key={pattern} className="pattern-list__item">
              <code className="truncate">{pattern}</code>
              {decorate?.(pattern)}
              <IconButton icon="x" size="sm" label={`Remove ${pattern}`} onClick={() => onChange(patterns.filter((p) => p !== pattern))} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="field__hint">{emptyHint ?? 'None yet.'}</p>
      )}
      {patterns.length > CHIP_LIMIT ? (
        <button type="button" className="link-button pattern-list__more" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? 'Show fewer' : `Show all ${patterns.length}`}
        </button>
      ) : null}
      <div className="row">
        <TextInput
          mono
          aria-label={`Add to ${label}`}
          placeholder={placeholder}
          value={draft}
          spellCheck={false}
          onChange={(e) => {
            setDraft(e.target.value)
            setNote(undefined)
          }}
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
      {note ? <p className="field__hint" role="status">{note}</p> : null}
    </div>
  )
}
