/**
 * The app's menu items as the entries a kit menu takes (ADR-0084). Pure and generic over what an icon or a shortcut is
 * rendered as, so it is tested without React. Relative imports only: the Vitest config has no `@/` alias.
 */

export interface MenuItemLike {
  id: string
  label: string
  /** One short line under the label, for choices that are not self-explanatory. */
  description?: string
  icon?: string
  shortcut?: string
  danger?: boolean
  disabled?: boolean
  /** Draws a divider above this item. */
  separated?: boolean
  onSelect(): void
}

export type MenuEntry<Node> =
  | { type: 'separator'; id: string }
  | { type: 'item'; id: string; label: string; description?: string; icon?: Node; shortcut?: Node; danger?: boolean; disabled?: boolean; onSelect(): void }

interface Renderers<Item, Node> {
  /** The icon of an item that has one. */
  icon(item: Item & { icon: string }): Node
  /** What stands where an icon would be, for an item without one in a menu where others have one (keeps labels aligned). */
  gap(): Node
  shortcut(item: Item & { shortcut: string }): Node
}

export function menuEntries<Item extends MenuItemLike, Node>(items: readonly Item[], render: Renderers<Item, Node>): MenuEntry<Node>[] {
  const anyIcon = items.some((item) => item.icon)
  return items.flatMap((item): MenuEntry<Node>[] => {
    const entry: MenuEntry<Node> = {
      type: 'item',
      id: item.id,
      label: item.label,
      ...(item.description ? { description: item.description } : {}),
      ...(item.icon ? { icon: render.icon({ ...item, icon: item.icon }) } : anyIcon ? { icon: render.gap() } : {}),
      ...(item.shortcut ? { shortcut: render.shortcut({ ...item, shortcut: item.shortcut }) } : {}),
      ...(item.danger ? { danger: true } : {}),
      ...(item.disabled ? { disabled: true } : {}),
      onSelect: item.onSelect
    }
    return item.separated ? [{ type: 'separator', id: `${item.id}-separator` }, entry] : [entry]
  })
}
