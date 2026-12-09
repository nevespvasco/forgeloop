import { Kbd } from '@/components/Kbd'
import { Modal } from '@/components/Modal'
import { SHORTCUT_GROUPS } from '@/lib/shortcuts'
import { useUi } from '@/state/ui'

export function ShortcutsDialog() {
  const open = useUi((s) => s.shortcutsOpen)
  const setOpen = useUi((s) => s.setShortcutsOpen)
  return (
    <Modal open={open} onClose={() => setOpen(false)} title="Keyboard shortcuts" size="lg">
      <div className="shortcuts">
        {SHORTCUT_GROUPS.map((group) => (
          <section key={group.title} aria-labelledby={`sc-${group.title}`}>
            <h3 id={`sc-${group.title}`} className="shortcuts__title">{group.title}</h3>
            <dl className="shortcuts__list">
              {group.items.map((item) => (
                <div key={`${group.title}:${item.keys}`} className="shortcuts__row">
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
