import type { ProviderConfig } from '@shared/domain'
import type { PriceRow } from '@/lib/pricing'
import { hotStore } from '@/state/hot'

/** The boxes that are text while they are edited and a list once saved. */
export interface ProviderDraft {
  isNew: boolean
  config: ProviderConfig
  modelsText: string
  priceRows: PriceRow[]
  argsText: string
  editArgsText: string
}

/**
 * The one provider with edits that are not saved, kept while the person looks at another page and offered again when they come back. In
 * memory only. A typed API key is never part of it.
 */
export const useProviderDraft = hotStore<{ draft: ProviderDraft | null; keep(draft: ProviderDraft): void; clear(): void }>(import.meta.hot, 'providerDraft', (set) => ({
  draft: null,
  keep: (draft) => set({ draft }),
  clear: () => set({ draft: null })
}))
