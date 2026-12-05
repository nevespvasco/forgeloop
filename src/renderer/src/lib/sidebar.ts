/** Window width (CSS px) below which the sidebar collapses to icons unless the user chose otherwise. */
export const NARROW_BREAKPOINT = 900

export type SidebarPreference = 'collapsed' | 'expanded'

/** An explicit user choice wins over the width-based default. */
export function resolveSidebarCollapsed(preference: SidebarPreference | undefined, narrow: boolean): boolean {
  if (preference === 'collapsed') return true
  if (preference === 'expanded') return false
  return narrow
}

/** Reads the stored preference; anything else means "no explicit choice", so the width-based default applies. */
export function parseSidebarPreference(stored: string | null): SidebarPreference | undefined {
  return stored === 'collapsed' || stored === 'expanded' ? stored : undefined
}
