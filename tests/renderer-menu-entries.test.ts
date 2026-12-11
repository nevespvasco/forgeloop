import { describe, expect, it, vi } from 'vitest'
import { menuEntries, type MenuItemLike } from '../src/renderer/src/lib/menuEntries'

const render = {
  icon: (item: { icon: string }) => `icon:${item.icon}`,
  gap: () => 'gap',
  shortcut: (item: { shortcut: string }) => `keys:${item.shortcut}`
}
const item = (patch: Partial<MenuItemLike> & { id: string }): MenuItemLike => ({ label: patch.id, onSelect: () => undefined, ...patch })

describe('menu entries (ADR-0086)', () => {
  it('keeps the order and puts a divider before an item that asks for one', () => {
    const entries = menuEntries([item({ id: 'a' }), item({ id: 'b', separated: true }), item({ id: 'c' })], render)
    expect(entries.map((e) => `${e.type}:${e.id}`)).toEqual(['item:a', 'separator:b-separator', 'item:b', 'item:c'])
  })

  it('carries label, description, danger, disabled and the select callback through', () => {
    const onSelect = vi.fn()
    const [entry] = menuEntries([item({ id: 'x', label: 'Delete…', description: 'Cannot be undone', danger: true, disabled: true, onSelect })], render)
    expect(entry).toMatchObject({ type: 'item', id: 'x', label: 'Delete…', description: 'Cannot be undone', danger: true, disabled: true })
    if (entry?.type === 'item') entry.onSelect()
    expect(onSelect).toHaveBeenCalledOnce()
  })

  it('renders icons and shortcuts with the given renderers', () => {
    const [entry] = menuEntries([item({ id: 'x', icon: 'copy', shortcut: 'mod+d' })], render)
    expect(entry).toMatchObject({ icon: 'icon:copy', shortcut: 'keys:mod+d' })
  })

  it('leaves a gap where an icon would be only when another item has one, so labels line up', () => {
    const mixed = menuEntries([item({ id: 'a', icon: 'copy' }), item({ id: 'b' })], render)
    expect(mixed.map((e) => (e.type === 'item' ? e.icon : undefined))).toEqual(['icon:copy', 'gap'])
    const plain = menuEntries([item({ id: 'a' }), item({ id: 'b' })], render)
    expect(plain.every((e) => e.type === 'item' && e.icon === undefined)).toBe(true)
  })

  it('does not add keys it has no value for', () => {
    const [entry] = menuEntries([item({ id: 'a' })], render)
    expect(Object.keys(entry ?? {}).sort()).toEqual(['id', 'label', 'onSelect', 'type'])
  })
})
