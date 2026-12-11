import { Icon } from '@/components/Icon'
import { Spinner } from '@/components/Spinner'
import type { FactoryDraft } from '../useFactoryDraft'

/** Where the autosave stands, said in words: the draft saves itself after a pause. */
export function SaveIndicator({ draft }: { draft: FactoryDraft }) {
  const { saveState, saveError, saveNow } = draft
  return (
    <span className={`save-indicator save-indicator--${saveState}`} role="status" aria-live="polite">
      {saveState === 'saving' ? <><Spinner size={12} /> Saving…</> : null}
      {saveState === 'saved' ? <><Icon name="check" size={12} /> Saved</> : null}
      {saveState === 'dirty' ? <>Unsaved changes</> : null}
      {saveState === 'error' ? (
        <>
          <Icon name="alert" size={12} /> Save failed{saveError ? `: ${saveError}` : ''}
          <button type="button" className="link-button" onClick={() => void saveNow()}>Retry</button>
        </>
      ) : null}
    </span>
  )
}
