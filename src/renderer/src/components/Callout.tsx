import type { ComponentProps } from 'react'
import { Callout as KitCallout } from '@nevespvasco/dark-ui-kit'

/**
 * The kit's notice with the app's quiet look (ADR-0092): a raised grey box, the icon and the title carry the tone. A tinted
 * background per tone sat badly on the graphite surfaces. The `callout` class is the hook for that rule in `components.css`.
 */
export function Callout({ className, ...rest }: ComponentProps<typeof KitCallout>) {
  return <KitCallout className={`callout${className ? ` ${className}` : ''}`} {...rest} />
}
