import type { ModelListResult } from '@shared/domain'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { hotStore } from './hot'

export interface ModelListEntry {
  state: 'loading' | 'ready'
  result?: ModelListResult
  at: number
}

interface ProviderModelsState {
  entries: Record<string, ModelListEntry>
  /** Asks the provider's endpoint once per key; `force` asks again. */
  load(key: string, providerId: string, force?: boolean): Promise<void>
}

/** A listing stays good for a minute: long enough to open several pickers, short enough to notice a newly pulled model. */
export const MODEL_LIST_TTL_MS = 60_000

const inflight = new Map<string, Promise<void>>()

export const useProviderModels = hotStore<ProviderModelsState>(import.meta.hot, 'providerModels', (set, get) => ({
  entries: {},
  load(key, providerId, force = false) {
    const current = get().entries[key]
    if (!force && current?.state === 'ready' && Date.now() - current.at < MODEL_LIST_TTL_MS) return Promise.resolve()
    const running = inflight.get(key)
    if (running) return running
    set({ entries: { ...get().entries, [key]: { state: 'loading', ...(current?.result ? { result: current.result } : {}), at: Date.now() } } })
    const task = api.providers
      .listModels(providerId)
      .catch((error): ModelListResult => ({ ok: false, models: [], source: 'stored', message: errorMessage(error) }))
      .then((result) => set({ entries: { ...get().entries, [key]: { state: 'ready', result, at: Date.now() } } }))
      .finally(() => inflight.delete(key))
    inflight.set(key, task)
    return task
  }
}))
