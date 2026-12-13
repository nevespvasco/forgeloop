import type { SiblingApp } from '@shared/domain'
import { pressSibling, SIBLING_OPENED_MS, type SiblingPhase } from '@shared/sibling-helpers'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { hotStore } from './hot'

interface SiblingState {
  /** The other app and whether it is installed here; null until the first answer. */
  app: SiblingApp | null
  phase: SiblingPhase
  /** Ask again: on start and whenever the window gets focus, so installing the other app lights the button up without a restart. */
  refresh(): Promise<void>
  /** Open the other app (or explain why not). */
  press(): Promise<void>
  dismiss(): void
  download(): Promise<void>
}

export const useSibling = hotStore<SiblingState>(import.meta.hot, 'sibling.store', (set, get) => ({
  app: null,
  phase: { kind: 'idle' },
  async refresh() {
    try {
      const app = await api.app.sibling()
      const now = get().app
      if (!now || now.installed !== app.installed || now.name !== app.name) set({ app })
    } catch {
      // The button only shows what it knows; a failed lookup leaves it as it was.
    }
  },
  async press() {
    if (get().phase.kind === 'opening') return
    if (!get().app) await get().refresh()
    const app = get().app
    if (!app) return
    set({ phase: { kind: 'opening' } })
    const phase = await pressSibling(api.app, app)
    set({ phase })
    if (phase.kind === 'opened') setTimeout(() => get().phase.kind === 'opened' && set({ phase: { kind: 'idle' } }), SIBLING_OPENED_MS)
    if (phase.kind === 'problem' && !phase.missing) void get().refresh()
  },
  dismiss: () => set({ phase: { kind: 'idle' } }),
  async download() {
    try {
      await api.app.openSiblingDownload()
      set({ phase: { kind: 'idle' } })
    } catch (error) {
      set({ phase: { kind: 'problem', missing: false, message: errorMessage(error) } })
    }
  }
}))
