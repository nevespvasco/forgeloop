import { Icon } from '@/components/Icon'
import { pluralize } from '@/lib/format'
import { LONG_NOTE_CHARS, isLongNote } from '@/lib/memoryGroups'
import './memory.css'

/** The length of a note as it is typed, with the nudge to keep it short once it reads like a report. */
export function NoteLength({ text }: { text: string }) {
  const long = isLongNote({ text })
  return (
    <p className={`memory-length${long ? ' memory-length--long' : ''}`} aria-live="polite">
      {long ? <Icon name="alert" size={13} /> : null}
      {pluralize(text.trim().length, 'character')}
      {long ? ` · over ${LONG_NOTE_CHARS}: this reads like a run report. Keep the facts a later run needs, or put it in the project’s docs.` : ''}
    </p>
  )
}
