import { Overline } from '@/components/Bits'
import { Kbd } from '@/components/Kbd'
import { ListRow } from '@/components/ListRow'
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
          <section key={group.title} aria-label={group.title}>
            <Overline className="shortcuts__title">{group.title}</Overline>
            <ul className="shortcuts__list" aria-label={`${group.title} shortcuts`}>
              {group.items.map((item) => (
                <ListRow key={item.keys + item.label} title={item.label} trailing={<Kbd shortcut={item.keys} />} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Modal>
  )
}
