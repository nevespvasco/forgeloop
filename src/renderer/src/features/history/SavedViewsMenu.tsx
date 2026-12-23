import { useState } from 'react'
import { Menu, type MenuItem } from '@/components/Menu'
import { confirm } from '@/state/confirm'
import { describeFilters, addView, parseViews, removeView, type SavedView } from '@/lib/savedViews'
import { prefKey } from '@/lib/storageKeys'

const KEY = prefKey('historyViews')

function load(): SavedView[] {
  try {
    return parseViews(window.localStorage.getItem(KEY))
  } catch {
    return []
  }
}

type Filters = Omit<SavedView, 'id' | 'name'>

/** Saves the current History filters under an automatic name and brings them back with one pick. Kept on this machine. */
export function SavedViewsMenu({ current, active, factoryName, projectName, onApply }: { current: Filters; active: boolean; factoryName(id: string): string | undefined; projectName(id: string): string | undefined; onApply(view: Filters): void }) {
  const [views, setViews] = useState(load)
  const persist = (next: SavedView[]): void => {
    setViews(next)
    try {
      window.localStorage.setItem(KEY, JSON.stringify(next))
    } catch {
      // Storage can be unavailable; the views then last until the page closes.
    }
  }
  const items: MenuItem[] = [
    { id: 'save', label: 'Save current filters', icon: 'bookmark', disabled: !active, description: active ? undefined : 'Choose a filter first', onSelect: () => persist(addView(views, { ...current, id: `v${Date.now().toString(36)}`, name: describeFilters(current, factoryName, projectName) })) },
    ...views.map<MenuItem>((v, i) => ({ id: v.id, label: v.name, icon: 'search', separated: i === 0, onSelect: () => onApply(v) })),
    ...views.map<MenuItem>((v, i) => ({ id: `rm-${v.id}`, label: `Remove “${v.name}”…`, icon: 'trash', danger: true, separated: i === 0, onSelect: async () => { if (await confirm({ title: 'Remove these saved filters?', message: `“${v.name}” is removed from this menu. Your runs are not touched.`, confirmLabel: 'Remove', danger: true })) persist(removeView(views, v.id)) } }))
  ]
  return <Menu label="Saved filters" align="end" icon="bookmark" items={items} />
}
