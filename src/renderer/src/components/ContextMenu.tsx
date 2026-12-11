import type { ReactElement } from 'react'
import { ContextMenu as KitContextMenu } from '@nevespvasco/dark-ui-kit'
import { kitMenuEntries, type MenuItem } from './Menu'

interface Props {
  items: readonly MenuItem[]
  /** The element that opens the menu on right-click, long press or Shift+F10. */
  children: ReactElement
}

/** The same menu as the three-dots one, opened where the user right-clicked (the kit's, so it places itself at the window's edge). */
export function ContextMenu({ items, children }: Props) {
  return <KitContextMenu items={kitMenuEntries(items)}>{children}</KitContextMenu>
}
