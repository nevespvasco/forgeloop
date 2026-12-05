import { useCallback, useEffect, useRef, useState } from 'react'
import type { Factory, FactoryTemplate } from '@shared/domain'
import type { FactoryDraft } from '@/features/factories/useFactoryDraft'
import { templateToDraft } from './templateDraft'

/**
 * A `FactoryDraft` over a template, held in memory. Nothing autosaves: the editor saves on purpose, either by updating the
 * template or by saving a copy. `dirty` drives the "unsaved changes" guard.
 */
export function useTemplateDraft(template: FactoryTemplate | undefined): FactoryDraft & { dirty: boolean; reset(): void } {
  const [factory, setFactory] = useState<Factory | null>(template ? templateToDraft(template) : null)
  const [dirty, setDirty] = useState(false)
  const loadedId = useRef(template?.id)

  // A different template (or the first load) starts a fresh draft.
  useEffect(() => {
    if (!template) return
    if (loadedId.current === template.id && factory) return
    loadedId.current = template.id
    setFactory(templateToDraft(template))
    setDirty(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [template?.id])

  const update = useCallback((recipe: (factory: Factory) => Factory): void => {
    setFactory((current) => (current ? recipe(current) : current))
    setDirty(true)
  }, [])

  return {
    factory,
    load: factory ? 'ready' : 'loading',
    saveState: dirty ? 'dirty' : 'saved',
    update,
    saveNow: async () => undefined,
    reload: () => undefined,
    dirty,
    reset: () => {
      if (template) setFactory(templateToDraft(template))
      setDirty(false)
    }
  }
}
