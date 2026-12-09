export const isMac: boolean =
  typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform)

const KEY_LABELS: Record<string, string> = {
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  enter: '↵',
  escape: 'Esc',
  ' ': 'Space'
}

/** Splits `mod+shift+k` into display parts, e.g. `['⌘', '⇧', 'K']` or `['Ctrl', 'Shift', 'K']`. */
export function shortcutParts(shortcut: string): string[] {
  return shortcut.split(/[+ ]/).map((part) => {
    const key = part.toLowerCase()
    if (key === 'mod') return isMac ? '⌘' : 'Ctrl'
    if (key === 'alt') return isMac ? '⌥' : 'Alt'
    if (key === 'shift') return isMac ? '⇧' : 'Shift'
    return KEY_LABELS[key] ?? (part.length === 1 ? part.toUpperCase() : part)
  })
}

export function shortcutText(shortcut: string): string {
  return shortcutParts(shortcut).join(isMac ? '' : '+')
}
