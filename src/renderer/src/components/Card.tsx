import type { ComponentProps } from 'react'
import { Card as KitCard } from '@nevespvasco/dark-ui-kit'

/**
 * A surface that holds a group of content (the kit's card: border, radius and fill). The `card` class is a hook for
 * the layout rules of feature CSS (`.card` stacks its children), and carries no look of its own.
 */
export function Card({ className, ...rest }: ComponentProps<typeof KitCard>) {
  return <KitCard className={`card${className ? ` ${className}` : ''}`} {...rest} />
}
