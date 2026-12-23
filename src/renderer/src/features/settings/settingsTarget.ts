import { hotStore } from '@/state/hot'

/** Set just before a link to Settings → Providers that is about the daily limits; the page opens them and forgets it. */
export const useSettingsTarget = hotStore<{ limits: boolean; openLimits(): void; clear(): void }>(import.meta.hot, 'settingsTarget', (set) => ({
  limits: false,
  openLimits: () => set({ limits: true }),
  clear: () => set({ limits: false })
}))
