import { useEffect } from 'react'
import type { Settings } from '@shared/domain'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { prefKey, readPref } from '@/lib/storageKeys'
import { setThemeAnimated, trackThemeOrigin } from '@/lib/themeTransition'
import { useCatalog } from './catalog'
import { toast } from './toasts'

const THEME = 'theme'

type ThemePreference = Settings['theme']
type ResolvedTheme = 'dark' | 'light'

/** The first apply after launch only confirms the cached theme; later switches are animated. */
let applied = false

const prefersLight = (): MediaQueryList => window.matchMedia('(prefers-color-scheme: light)')

export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference === 'system') return prefersLight().matches ? 'light' : 'dark'
  return preference
}

/** Applies a cached preference before React mounts, avoiding a flash of the wrong theme. */
export function applyCachedTheme(): void {
  try {
    const cached = readPref(window.localStorage, THEME)
    if (cached === 'dark' || cached === 'light' || cached === 'system') {
      document.documentElement.dataset.theme = resolveTheme(cached)
    }
  } catch {
    /* default (dark) stays */
  }
}

function apply(preference: ThemePreference, scale: number): void {
  setThemeAnimated(resolveTheme(preference), applied)
  applied = true
  document.documentElement.style.setProperty('--ui-scale', String(scale))
  try {
    window.localStorage.setItem(prefKey(THEME), preference)
  } catch {
    /* cache is optional */
  }
}

/** Keeps `<html>` in sync with the stored theme and UI scale (and the OS when set to follow it). */
export function useApplyAppearance(): void {
  const settings = useCatalog((s) => s.settings.data)
  // Until settings load, the cached theme from `applyCachedTheme` stands: applying a default here would
  // flash (and, now, animate) the wrong theme at launch for anyone on light.
  const theme = settings?.theme
  const scale = settings?.uiScale ?? 1
  useEffect(() => trackThemeOrigin(), [])
  useEffect(() => {
    if (!theme) return
    apply(theme, scale)
    if (theme !== 'system') return
    const query = prefersLight()
    const onChange = (): void => apply(theme, scale)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [theme, scale])
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings | null> {
  const catalog = useCatalog.getState()
  const previous = catalog.settings.data
  if (previous) catalog.setSettings({ ...previous, ...patch })
  try {
    const saved = await api.settings.set(patch)
    catalog.setSettings(saved)
    return saved
  } catch (error) {
    if (previous) catalog.setSettings(previous)
    toast.error('Could not save settings', errorMessage(error))
    return null
  }
}

export function toggleTheme(): void {
  const current = resolveTheme(useCatalog.getState().settings.data?.theme ?? 'dark')
  void saveSettings({ theme: current === 'dark' ? 'light' : 'dark' })
}
