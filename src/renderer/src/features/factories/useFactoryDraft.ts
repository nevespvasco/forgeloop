import { useCallback, useEffect, useRef, useState } from 'react'
import type { Factory } from '@shared/domain'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { useCatalog } from '@/state/catalog'

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error'
export type DraftLoad = 'loading' | 'ready' | 'missing' | 'error'

export interface FactoryDraft {
  factory: Factory | null
  load: DraftLoad
  loadError?: string
  saveState: SaveState
  saveError?: string
  update(recipe: (factory: Factory) => Factory): void
  saveNow(): Promise<void>
  reload(): void
}

const AUTOSAVE_DELAY_MS = 700

/**
 * Local, editable copy of a factory with debounced autosave.
 * Edits made while a save is in flight are never lost: they mark the draft dirty again and are saved next.
 */
export function useFactoryDraft(id: string): FactoryDraft {
  const [factory, setFactory] = useState<Factory | null>(null)
  const [load, setLoad] = useState<DraftLoad>('loading')
  const [loadError, setLoadError] = useState<string>()
  const [saveState, setSaveState] = useState<SaveState>('saved')
  const [saveError, setSaveError] = useState<string>()
  const [nonce, setNonce] = useState(0)

  const latest = useRef<Factory | null>(null)
  const dirty = useRef(false)
  const saving = useRef(false)
  const failed = useRef(false)
  const timer = useRef<number>(0)

  const save = useCallback(async (): Promise<void> => {
    window.clearTimeout(timer.current)
    if (saving.current || !dirty.current || !latest.current) return
    saving.current = true
    dirty.current = false
    setSaveState('saving')
    try {
      const stored = await api.factories.save(latest.current)
      useCatalog.getState().upsertFactory(stored)
      if (latest.current) {
        latest.current = { ...latest.current, updatedAt: stored.updatedAt }
        setFactory(latest.current)
      }
      setSaveError(undefined)
      setSaveState(dirty.current ? 'dirty' : 'saved')
    } catch (error) {
      dirty.current = true
      failed.current = true
      setSaveError(errorMessage(error))
      setSaveState('error')
    } finally {
      saving.current = false
      if (dirty.current && !failed.current) timer.current = window.setTimeout(() => void save(), AUTOSAVE_DELAY_MS)
    }
  }, [])

  const retry = useCallback(async (): Promise<void> => {
    failed.current = false
    await save()
  }, [save])

  useEffect(() => {
    let cancelled = false
    setLoad('loading')
    api.factories.get(id).then(
      (loaded) => {
        if (cancelled) return
        latest.current = loaded
        dirty.current = false
        setFactory(loaded)
        setSaveState('saved')
        setLoad(loaded ? 'ready' : 'missing')
      },
      (error: unknown) => {
        if (cancelled) return
        setLoadError(errorMessage(error))
        setLoad('error')
      }
    )
    return () => {
      cancelled = true
    }
  }, [id, nonce])

  // A rename made elsewhere (the sidebar menu) reaches the open editor, so its next autosave does not bring the old name back.
  useEffect(
    () =>
      useCatalog.subscribe((state) => {
        const stored = state.factories.data.find((f) => f.id === id)
        const mine = latest.current
        if (!stored || !mine || (stored.name === mine.name && stored.description === mine.description)) return
        if (dirty.current || saving.current) return
        latest.current = { ...mine, name: stored.name, description: stored.description }
        setFactory(latest.current)
      }),
    [id]
  )

  // Flush pending edits when leaving the editor or hiding the window.
  useEffect(() => {
    const flush = (): void => void save()
    const onHidden = (): void => {
      if (document.visibilityState === 'hidden') flush()
    }
    document.addEventListener('visibilitychange', onHidden)
    window.addEventListener('pagehide', flush)
    return () => {
      document.removeEventListener('visibilitychange', onHidden)
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [save])

  const update = useCallback(
    (recipe: (current: Factory) => Factory): void => {
      if (!latest.current) return
      latest.current = recipe(latest.current)
      dirty.current = true
      failed.current = false
      setFactory(latest.current)
      setSaveState((s) => (s === 'saving' ? s : 'dirty'))
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => void save(), AUTOSAVE_DELAY_MS)
    },
    [save]
  )

  return {
    factory,
    load,
    loadError,
    saveState,
    saveError,
    update,
    saveNow: retry,
    reload: () => setNonce((n) => n + 1)
  }
}
