/** Every keyboard shortcut the app documents, in one table. The cheat sheet reads it; the palette shows the same keys. */
export interface ShortcutGroup {
  title: string
  items: { keys: string; label: string }[]
}

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    title: 'Global',
    items: [
      { keys: 'mod+k', label: 'Command palette' },
      { keys: 'mod+n', label: 'New factory' },
      { keys: 'mod+,', label: 'Open settings' },
      { keys: 'mod+b', label: 'Toggle sidebar' },
      { keys: '?', label: 'Show this cheat sheet' },
      { keys: 'Escape', label: 'Close dialog, palette or cancel editing' }
    ]
  },
  {
    title: 'Navigation',
    items: [
      { keys: 'mod+9', label: 'Home' },
      { keys: 'mod+1', label: 'Factories' },
      { keys: 'mod+2', label: 'History' },
      { keys: 'mod+3', label: 'Templates' },
      { keys: 'mod+4', label: 'Memory' },
      { keys: 'mod+5', label: 'Settings' },
      { keys: 'mod+6', label: 'Work' },
      { keys: 'mod+7', label: 'Projects' },
      { keys: 'mod+8', label: 'Usage' }
    ]
  },
  {
    title: 'Go to (press g, then)',
    items: [
      { keys: 'g d', label: 'Needs you' },
      { keys: 'g w', label: 'Work' },
      { keys: 'g f', label: 'Factories' },
      { keys: 'g h', label: 'History' },
      { keys: 'g p', label: 'Projects' },
      { keys: 'g u', label: 'Usage' },
      { keys: 'g s', label: 'Settings' }
    ]
  },
  {
    title: 'Lists',
    items: [
      { keys: '/', label: 'Focus search' },
      { keys: 'j', label: 'Next item' },
      { keys: 'k', label: 'Previous item' },
      { keys: 'Enter', label: 'Open the focused item' }
    ]
  },
  {
    title: 'Needs you',
    items: [
      { keys: 'j', label: 'Next waiting item' },
      { keys: 'k', label: 'Previous waiting item' },
      { keys: 'Enter', label: 'Open or close the row to answer it' },
      { keys: 'mod+Enter', label: 'Approve what the open row shows' }
    ]
  },
  {
    title: 'Factory',
    items: [
      { keys: 'mod+Enter', label: 'Run the open factory' },
      { keys: 'alt+ArrowUp', label: 'Move step up (focus a step)' },
      { keys: 'alt+ArrowDown', label: 'Move step down (focus a step)' }
    ]
  }
]
