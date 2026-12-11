import type { ReactNode } from 'react'
import { DropdownMenu as KitDropdownMenu } from '@nevespvasco/dark-ui-kit'
import { menuEntries } from '@/lib/menuEntries'
import { Button, IconButton } from './Button'
import { Icon, type IconName } from './Icon'
import { Kbd } from './Kbd'

export interface MenuItem {
  id: string
  label: string
  /** One short line under the label, for choices that are not self-explanatory. */
  description?: string
  icon?: IconName
  /** Colour family of the icon (a step kind's tone, ADR-0050). */
  tone?: string
  shortcut?: string
  danger?: boolean
  disabled?: boolean
  /** Draws a divider above this item. */
  separated?: boolean
  onSelect(): void
}

/** The kit's menu entries for the app's items: the same for the three-dots menu and the right-click menu. */
export function kitMenuEntries(items: readonly MenuItem[]): ReturnType<typeof menuEntries<MenuItem, ReactNode>> {
  return menuEntries<MenuItem, ReactNode>(items, {
    icon: (item) =>
      item.tone ? (
        <span className="menu__tone" data-tone={item.tone}>
          <Icon name={item.icon as IconName} />
        </span>
      ) : (
        <Icon name={item.icon as IconName} />
      ),
    gap: () => <span className="menu__icon-gap" />,
    shortcut: (item) => <Kbd shortcut={item.shortcut} />
  })
}

interface MenuProps {
  items: readonly MenuItem[]
  /** Visible label; omit for an icon-only trigger (then `label` becomes the accessible name). */
  label: string
  icon?: IconName
  iconOnly?: boolean
  variant?: 'primary' | 'secondary' | 'ghost'
  align?: 'start' | 'end'
  size?: 'sm' | 'md'
  header?: ReactNode
}

/**
 * A button that opens a menu (the kit's: Radix, so type-ahead, arrow keys, Escape and placement that flips at the
 * window's edge come with it). The menu is announced under the trigger's name.
 */
export function Menu({ items, label, icon, iconOnly, variant = iconOnly ? 'ghost' : 'secondary', align = 'start', size = 'md', header }: MenuProps) {
  return (
    <KitDropdownMenu items={kitMenuEntries(items)} align={align} header={header}>
      {iconOnly ? (
        <IconButton icon={icon ?? 'more'} label={label} size={size} variant={variant === 'primary' ? 'secondary' : variant} />
      ) : (
        <Button variant={variant} size={size} icon={icon}>
          {label}
          <Icon name="chevronDown" size={14} />
        </Button>
      )}
    </KitDropdownMenu>
  )
}
