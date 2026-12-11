import { MetaRow } from '@/components/MetaRow'
import { StatusLabel } from '@/components/StatusLabel'
import { pluralize } from '@/lib/format'
import { LONG_NOTE_CHARS, isLongNote } from '@/lib/memoryGroups'
import './memory.css'

/** The length of a note as it is typed, with the nudge to keep it short once it reads like a report. */
export function NoteLength({ text }: { text: string }) {
  const long = isLongNote({ text })
  return (
    <div className="memory-length" aria-live="polite">
      <MetaRow tone="muted" items={[pluralize(text.trim().length, 'character')]} />
      {long ? <StatusLabel tone="warning" icon="alert">Over {LONG_NOTE_CHARS}: this reads like a run report. Keep the facts a later run needs, or put it in the project’s docs.</StatusLabel> : null}
    </div>
  )
}
