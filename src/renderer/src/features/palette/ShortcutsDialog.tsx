import { Kbd } from '@/components/Kbd'
import { Modal } from '@/components/Modal'
import { useUi } from '@/state/ui'

const GROUPS: { title: string; items: { keys: string; label: string }[] }[] = [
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
      { keys: 'mod+1', label: 'Factories' },
      { keys: 'mod+2', label: 'History' },
      { keys: 'mod+3', label: 'Templates' },
      { keys: 'mod+4', label: 'Memory' },
      { keys: 'mod+5', label: 'Settings' },
      { keys: 'mod+6', label: 'Work' },
      { keys: 'mod+7', label: 'Projects' }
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
    title: 'Factory',
    items: [
      { keys: 'mod+Enter', label: 'Run the open factory' },
      { keys: 'alt+ArrowUp', label: 'Move step up (focus a step)' },
      { keys: 'alt+ArrowDown', label: 'Move step down (focus a step)' }
    ]
  }
]

export function ShortcutsDialog() {
  const open = useUi((s) => s.shortcutsOpen)
  const setOpen = useUi((s) => s.setShortcutsOpen)
  return (
    <Modal open={open} onClose={() => setOpen(false)} title="Keyboard shortcuts" size="lg">
      <div className="shortcuts">
        {GROUPS.map((group) => (
          <section key={group.title} aria-labelledby={`sc-${group.title}`}>
            <h3 id={`sc-${group.title}`} className="shortcuts__title">{group.title}</h3>
            <dl className="shortcuts__list">
              {group.items.map((item) => (
                <div key={item.keys} className="shortcuts__row">
                  <dt>{item.label}</dt>
                  <dd><Kbd shortcut={item.keys} /></dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  )
}
